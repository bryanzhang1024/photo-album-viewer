/** @jest-environment node */
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
let dir;
beforeEach(()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),'image-preview-'));});
afterEach(()=>fs.rmSync(dir,{recursive:true,force:true}));
test('converts TIFF into a browser preview cache while preserving the source bytes', async()=>{
 const source=path.join(dir,'photo.tiff');
 await sharp({create:{width:5,height:7,channels:3,background:'red'}}).tiff().toFile(source);
 const original=fs.readFileSync(source);
 const service = require('../../src/main/services/ImagePreviewService');
 expect(typeof service.resolveBrowserImage).toBe('function');
 const output=await service.resolveBrowserImage(source,path.join(dir,'cache'));
 expect(output).not.toBe(source);
 expect((await sharp(output).metadata()).format).toBe('png');
 expect(fs.readFileSync(source)).toEqual(original);
 expect(await service.resolveBrowserImage(source,path.join(dir,'cache'))).toBe(output);
});

test('a decoder retry repairs only the broken cached PNG', async () => {
  const { resolveBrowserImage } = require('../../src/main/services/ImagePreviewService');
  const source = path.join(dir, 'photo.tiff');
  const cache = path.join(dir, 'cache');
  await sharp({ create: { width: 5, height: 7, channels: 3, background: 'red' } }).tiff().toFile(source);
  const preview = await resolveBrowserImage(source, cache);
  const neighboringPreview = path.join(cache, 'untouched.png');
  await fs.promises.writeFile(neighboringPreview, 'other preview');
  await fs.promises.writeFile(preview, 'nonempty corrupt PNG');

  await expect(resolveBrowserImage(source, cache, null, { retry: true })).resolves.toBe(preview);
  expect((await sharp(preview).raw().toBuffer()).length).toBeGreaterThan(0);
  expect(await fs.promises.readFile(neighboringPreview, 'utf8')).toBe('other preview');
});
