#!/usr/bin/env python3
"""Bounded, offline extraction. Original bytes are never modified or executed."""
import sys,json,os,re,subprocess,zipfile,resource,warnings,posixpath
from pathlib import Path
from xml.etree import ElementTree as ET
os.umask(0o077)
resource.setrlimit(resource.RLIMIT_AS,(768*1024*1024,768*1024*1024))
resource.setrlimit(resource.RLIMIT_FSIZE,(8*1024*1024,8*1024*1024))
resource.setrlimit(resource.RLIMIT_CPU,(18,18))
p=Path(sys.argv[1]);name=sys.argv[2];mime=sys.argv[3];out=p.parent
MAX_TEXT=2_000_000

def xml(z,member):
    raw=z.read(member)
    if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():raise ValueError('文档包含不支持的 XML 声明')
    return ET.fromstring(raw)
def local(tag):return tag.rsplit('}',1)[-1]
def package_order(z,names,document,rels_path,tag,base):
    if document not in names or rels_path not in names:return []
    rels={n.attrib.get('Id'):n for n in xml(z,rels_path)};ordered=[]
    for node in xml(z,document).iter():
        if local(node.tag)!=tag:continue
        rid=next((value for key,value in node.attrib.items() if key.endswith('}id')),None)
        relation=rels.get(rid)
        if relation is None or relation.attrib.get('TargetMode')=='External':continue
        target=relation.attrib.get('Target','')
        member=posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join(base,target))
        if member not in names or not member.startswith(base+'/'):raise ValueError('Office 文档引用的页面不存在或越界')
        ordered.append((node,member))
    return ordered
def image(source,target):
    from PIL import Image,ImageOps
    warnings.simplefilter('error',Image.DecompressionBombWarning)
    Image.MAX_IMAGE_PIXELS=32_000_000
    with Image.open(source) as im:
        im.seek(0);im=ImageOps.exif_transpose(im);im.thumbnail((2560,2560));im=im.convert('RGB');im.save(target,'JPEG',quality=90)
    return {'path':str(target),'mime':'image/jpeg'}
def extract():
    head=p.read_bytes()[:32];ext=Path(name).suffix.lower();result={'text':'','images':[],'note':''}
    if head.startswith(b'%PDF-'):
        result['kind']='pdf';text_file=out/'pdf-text.txt'
        try:
            info=subprocess.run(['/usr/bin/pdfinfo',str(p)],capture_output=True,timeout=5)
            match=re.search(rb'^Pages:\s+(\d+)',info.stdout,re.M);pages=int(match[1]) if match else None
            result['pages']=pages
            run=subprocess.run(['/usr/bin/pdftotext','-layout','-enc','UTF-8',str(p),str(text_file)],capture_output=True,timeout=8)
            if text_file.exists():result['text']=text_file.read_text('utf-8',errors='replace')
            if run.returncode:result['note']='PDF 文字提取未完整完成；原件已保留。'
            rendered=min(pages,2) if pages else 1
            cmd=['/usr/bin/pdftoppm','-f','1','-l',str(rendered),'-scale-to','1800','-jpeg','-jpegopt','quality=88',str(p),str(out/'page')]
            run=subprocess.run(cmd,capture_output=True,timeout=10)
            for f in sorted(out.glob('page-*.jpg'))[:2]:result['images'].append({'path':str(f),'mime':'image/jpeg'})
            coverage=f'共 {pages} 页' if pages else '总页数未确认'
            result['note']+=f' PDF {coverage}；图片预览仅前 {len(result["images"])} 页，未预览其余页面的图表。'
            if not result['text'].strip():result['note']+=' 未提取到文字（可能是扫描件或加密文件）。'
        except (subprocess.TimeoutExpired,OSError):
            if text_file.exists():result['text']=text_file.read_text('utf-8',errors='replace')
            result['note']+=' PDF 解析工具失败或超时；原件已保留，已提取内容可能不完整。'
        return result
    signatures=(b'\x89PNG\r\n\x1a\n',b'\xff\xd8\xff',b'GIF87a',b'GIF89a',b'BM',b'II*\x00',b'MM\x00*')
    if head.startswith(signatures) or head.startswith(b'RIFF') and head[8:12]==b'WEBP':
        result.update(kind='image',images=[image(p,out/'preview.jpg')],note='使用原图生成的图片预览；超大图缩放至最长边 2560，动图仅首帧。');return result
    if head.startswith(b'PK\x03\x04'):
        with zipfile.ZipFile(p) as z:
            infos=z.infolist()
            if len(infos)>2000 or sum(i.file_size for i in infos)>80*1024*1024 or any(i.file_size>16*1024*1024 for i in infos):raise ValueError('压缩文档解压体积超出解析上限')
            names=set(z.namelist());parts=[]
            if 'word/document.xml' in names:
                result['kind']='docx';root=xml(z,'word/document.xml')
                for para in root.iter():
                    if local(para.tag)=='p':parts.append(''.join(n.text or '' for n in para.iter() if local(n.tag)=='t'))
                result['note']='Word 文字与表格中的段落已提取；内嵌图片、公式图形、页眉页脚和版式未解析。'
            elif 'xl/workbook.xml' in names:
                result['kind']='xlsx';strings=[]
                if 'xl/sharedStrings.xml' in names:
                    for si in xml(z,'xl/sharedStrings.xml'):
                        strings.append(''.join(n.text or '' for n in si.iter() if local(n.tag)=='t'))
                book=xml(z,'xl/workbook.xml');sheet_names=[n.attrib.get('name','') for n in book.iter() if local(n.tag)=='sheet']
                sheets=sorted((n for n in names if re.fullmatch(r'xl/worksheets/sheet\d+\.xml',n)),key=lambda n:int(re.search(r'sheet(\d+)',n)[1]))
                order=package_order(z,names,'xl/workbook.xml','xl/_rels/workbook.xml.rels','sheet','xl')
                if order:sheets=[member for node,member in order];sheet_names=[node.attrib.get('name','') for node,member in order]
                for index,sheet in enumerate(sheets):
                    parts.append('工作表：'+(sheet_names[index] if index<len(sheet_names) else sheet))
                    for row in xml(z,sheet).iter():
                        if local(row.tag)!='row':continue
                        cells=[]
                        for cell in row:
                            if local(cell.tag)!='c':continue
                            typ=cell.attrib.get('t');value=next((n.text or '' for n in cell if local(n.tag)=='v'),'')
                            if typ=='s' and value:value=strings[int(value)]
                            if typ=='inlineStr':value=''.join(n.text or '' for n in cell.iter() if local(n.tag)=='t')
                            formula=next((n.text for n in cell if local(n.tag)=='f'),None)
                            if formula and not value:value='[公式无缓存值] '+formula
                            if value:cells.append(cell.attrib.get('r','')+'='+value)
                        parts.append('\t'.join(cells))
                result['note']='Excel 单元格文字和缓存数值已提取；未执行公式、宏、外部链接，图表与日期格式未还原。'
            elif 'ppt/presentation.xml' in names:
                result['kind']='pptx';slides=sorted((n for n in names if re.fullmatch(r'ppt/slides/slide\d+\.xml',n)),key=lambda n:int(re.search(r'slide(\d+)',n)[1]))
                order=package_order(z,names,'ppt/presentation.xml','ppt/_rels/presentation.xml.rels','sldId','ppt')
                if order:slides=[member for node,member in order]
                for index,slide in enumerate(slides):parts.append(f'幻灯片 {index+1}\n'+'\n'.join(n.text or '' for n in xml(z,slide).iter() if local(n.tag)=='t'))
                result['note']='PowerPoint 幻灯片文字已提取；图片、图表、动画和演讲者备注未解析。'
            else:return dict(result,kind='unsupported',note='已保存原件；暂不展开普通压缩包或未识别的压缩格式。')
            result['text']='\n'.join(parts);return result
    text_ext={'.txt','.md','.markdown','.csv','.tsv','.json','.jsonl','.log','.py','.js','.mjs','.ts','.tsx','.jsx','.html','.htm','.css','.xml','.yaml','.yml','.toml','.ini','.conf','.sql','.sh','.c','.h','.cpp','.go','.rs','.java','.tex','.srt','.vtt'}
    if ext in text_ext or mime.startswith('text/') or mime in ('application/json','application/xml'):
        raw=p.read_bytes()
        if raw.startswith((b'\xff\xfe',b'\xfe\xff')):text=raw.decode('utf-16')
        else:
            try:text=raw.decode('utf-8-sig')
            except UnicodeDecodeError:text=raw.decode('gb18030')
        if '\x00' in text or sum(ord(c)<32 and c not in '\n\r\t\f' for c in text)>max(8,len(text)//100):raise ValueError('文件看起来是二进制，未作为文字解析')
        return dict(result,kind='text',text=text,note='按文字读取；未执行其中的代码、脚本或链接。')
    return dict(result,kind='unsupported',note='已保存原件；此格式暂不自动解析。语音、视频、旧版 doc/xls/ppt 可转成受支持格式后发送。')
try:
    data=extract();text=data.pop('text','');limited=len(text)>MAX_TEXT
    if limited:text=text[:MAX_TEXT];data['note']+=' 提取文本超过 200 万字符，保存的是前部提取内容，原件完整保留。'
    if text.strip():
        target=out/'extracted.txt';target.write_text(text,'utf-8');data['textPath']=str(target);data['characters']=len(text)
    data['textLimited']=limited
    print(json.dumps(data,ensure_ascii=False))
except Exception as e:
    # No parser stderr, signed URLs or document contents enter diagnostics.
    print(json.dumps({'kind':'unsupported','note':'原件已保存，解析失败：'+(str(e) if isinstance(e,ValueError) and len(str(e))<100 else type(e).__name__),'images':[]},ensure_ascii=False))
