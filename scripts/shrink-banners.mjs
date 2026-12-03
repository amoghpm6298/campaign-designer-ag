// One-off (2026-12-03): banners made before shrinkBanner existed. For each <offer>-banner.png in data/offer-assets,
// keep the original as <offer>-banner-full.png and replace the served file with a 720 px copy. Re-runnable: a banner
// that already has its -full original is left alone. Free: no image model is called.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const root = join(process.cwd(), 'data', 'offer-assets');
if (!existsSync(root)) process.exit(0);
for (const bank of readdirSync(root)) {
  for (const f of readdirSync(join(root, bank))) {
    if (!f.endsWith('-banner.png')) continue;
    const file = join(root, bank, f);
    const full = file.replace(/-banner\.png$/, '-banner-full.png');
    if (existsSync(full)) continue;
    const data = readFileSync(file);
    writeFileSync(full, data);
    const small = await sharp(data).resize({ width: 720, withoutEnlargement: true, kernel: 'lanczos3' }).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
    writeFileSync(`${file}.tmp`, small);
    renameSync(`${file}.tmp`, file);
    console.log(`${bank}/${f}: ${Math.round(data.length / 1024)} KB -> ${Math.round(small.length / 1024)} KB`);
  }
}
