import test from 'node:test';
import assert from 'node:assert/strict';
import {ImageGeneration,pngSize} from '../src/image-generation.mjs';

test('Seedream submits one image to the fixed Agent Plan endpoint and validates the returned PNG',async()=>{
  const encoded='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrskAAAAASUVORK5CYII=';
  let called=0;
  const images=new ImageGeneration({arkKey:'fixture-only',fetcher:async(url,options)=>{
    called++;
    assert.equal(url,'https://ark.cn-beijing.volces.com/api/plan/v3/images/generations');
    assert.equal(options.headers.Authorization,'Bearer fixture-only');
    assert.equal(JSON.parse(options.body).model,'doubao-seedream-5.0-flash');
    assert.equal(JSON.parse(options.body).response_format,'b64_json');
    return Response.json({data:[{b64_json:encoded}]});
  }});
  assert.deepEqual(pngSize(await images.generate('seedream',{prompt:'a sun',aspect:'landscape'},new AbortController().signal)),{width:1,height:1});
  assert.equal(called,1);
  assert.throws(()=>pngSize(Buffer.from('not an image')),/有效 PNG/);
});
