import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const policy = JSON.parse(fs.readFileSync(path.join(root, 'scripts/release-policy.json'), 'utf8'));
const fixtureSecrets = policy.syntheticCredentialLiterals;
const fixtureAddresses = policy.syntheticPrivateAddresses ?? {};
// Explicitly reviewed fictional UI screenshots; no general binary publication exemption.
const screenshots = new Set(policy.reviewedScreenshotAssets ?? []);
const topFiles = new Set(['.env.example', '.gitignore', '.npmrc', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'package.json', 'npm-shrinkwrap.json', 'tsconfig.json']);
const failures = [];
const locked=JSON.parse(fs.readFileSync(path.join(root,'npm-shrinkwrap.json'),'utf8')).packages[''];
for (const key of ['name','version','dependencies','devDependencies','peerDependencies','peerDependenciesMeta','engines']) {
  if (!isDeepStrictEqual(pkg[key],locked[key])) failures.push('npm-shrinkwrap.json differs from package.json in '+key);
}
const bins=Object.fromEntries(Object.entries(pkg.bin).map(([name,file])=>[name,file.replace(/^\.\//,'')]));
if (!isDeepStrictEqual(bins,locked.bin)) failures.push('CLI entry points differ from npm-shrinkwrap.json');
const envExamples = new Set(['.env.example']);
const forbid = /(?:^|\/)(?:\.env(?:\.[^/]+)?|id_rsa|id_ed25519)(?:$)|\.(?:db(?:-[^/]*)?|sqlite(?:3)?(?:-[^/]*)?|bak|pem|key|p12|pfx|onnx|node|log|tgz|png|jpg|pdf|docx|zip)$/i;
const secrets = /(?:sk-[A-Za-z0-9_-]{16,}|\bark-[\w-]{16,}|(?:gh[pousr]|github_pat)_\w{16,}|AKIA[A-Z0-9]{16}|LTAI[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9_.=-]{25,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:api[_-]?key|secret|password|access[_-]?token)["']?\s*[:=]\s*["']([A-Za-z0-9+/_=-]{16,})["']|(?:api[_-]?key|secret|password|access[_-]?token)\s*=\s*([A-Za-z0-9+/_=-]{16,}))/gi;
const personalPath = /\/home\/[^\s/"'<>`]+(?:\/[^\s"'<>`]+)?/g;
for (const name of screenshots) {
  if (!/^web\/guide\/[a-z0-9-]+\.jpg$/.test(name) || !pkg.files.includes(name))
    failures.push(`${name}: screenshot must be an explicit web/guide JPEG asset`);
}
function inspect(name, data) {
  if (screenshots.has(name)) {
    if (data.length > 1_000_000 || data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff || data[data.length-2] !== 0xff || data[data.length-1] !== 0xd9)
      failures.push(`${name}: invalid or oversized reviewed JPEG`);
    return;
  }
  if (data.includes(0)) { failures.push(`${name}: unexpected binary`); return; }
  const text = data.toString('utf8');
  for (const match of text.matchAll(secrets)) {
    const value = match[1] ?? match[2];
    // Built JS contains the same audited synthetic checks as its source TS.
    const fixturePath = name.startsWith('dist/') ? name.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts') : name;
    if (!value || !fixtureSecrets[fixturePath]?.includes(value))
      failures.push(`${name}: credential signature (value suppressed)`);
  }
  if (text.match(personalPath)) {
    failures.push(`${name}: hardcoded home-directory path`);
  }
  for (const [address] of text.matchAll(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g)) {
    if (!fixtureAddresses[name]?.some(octets => octets.join('.') === address)) failures.push(`${name}: private network address`);
  }
}

if (pkg.license !== 'MIT' || !fs.existsSync(path.join(root, 'LICENSE'))) failures.push('Project MIT license is missing');
if (pkg.repository?.url !== 'git+https://github.com/sukichen/MindPond.git') failures.push('Unexpected public repository URL');
if (pkg.files.some(name => name.includes('*'))) failures.push('npm files must be explicit; wildcard publication is forbidden');
const sourceFiles = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
// The skill is also installed by copying just this directory. A valid
// repository link can still be missing from that copy or from the npm tarball.
const skillDir = 'docs/skills/mindpond-memory/';
const skillFiles = new Set([skillDir + 'SKILL.md']);
for (const name of new Set(sourceFiles)) {
  const full = path.join(root, name);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
  if (!envExamples.has(name) && !screenshots.has(name) && forbid.test(name)) failures.push(`${name}: private/binary file type`);
  const permitted = topFiles.has(name) || /^(?:src|web|scripts|examples|licenses|\.github)\//.test(name)
    || /^evals\/(?:anchors|datasets|fixtures)\//.test(name)
    || (name.startsWith('docs/') && (pkg.files.includes(name) || name === 'docs/adr/0001-product-boundaries.md'));
  if (!permitted) failures.push(`${name}: source publication allowlist`);
  inspect(name, fs.readFileSync(full));
  if (name.endsWith('.md')) {
    const text = fs.readFileSync(full, 'utf8');
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (!target || /^(?:https?:|mailto:)/.test(target)) continue;
      const resolved = path.resolve(path.dirname(full), target);
      if (!fs.existsSync(resolved)) failures.push(`${name}: missing local link ${target}`);
      if (name.startsWith(skillDir)) {
        const relative = path.relative(root, resolved).split(path.sep).join('/');
        if (!relative.startsWith(skillDir)) failures.push(`${name}: link outside standalone skill ${target}`);
        else skillFiles.add(relative);
      }
    }
  }
}
// Static browser code must identify its own build so a stale page is detectable.
if(!fs.readFileSync(path.join(root,'web/office.js'),'utf8').includes("UI_VERSION='"+pkg.version+"'"))failures.push('web/office.js: browser version differs from package.json');
// Do not run prepack recursively. Scan the exact npm file list and compiled output.
const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: root, maxBuffer: 8_000_000 }).toString())[0];
for (const { path: name } of packed.files) {
  if(name.startsWith('dist/')&&/\.(?:js|d\.ts)$/.test(name)&&!fs.existsSync(path.join(root,name.replace(/^dist\//,'src/').replace(/\.(?:d\.ts|js)$/,'.ts'))))
    failures.push(`${name}: obsolete compiler output without a source file; run npm run build`);
  const permitted = ['package.json', 'README.md', 'LICENSE', 'npm-shrinkwrap.json'].includes(name)
    || pkg.files.some(entry => entry === name || (entry.endsWith('/') && name.startsWith(entry)));
  if (!permitted || (name !== '.env.example' && !screenshots.has(name) && forbid.test(name))) failures.push(`${name}: npm publication allowlist`);
  inspect(name, fs.readFileSync(path.join(root, name)));
}
for (const required of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses/dependencies.txt', 'licenses/inventory.json', 'dist/server.js', 'dist/mcp.js', ...skillFiles])
  if (!packed.files.some(file => file.path === required)) failures.push(`${required}: missing from package`);
if (failures.length) throw new Error('Public release rejected:\n' + [...new Set(failures)].join('\n'));
console.log(`PASS public source (${new Set(sourceFiles).size} files), npm package (${packed.files.length} files), licenses and documentation links`);
