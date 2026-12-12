import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

for (const directory of ['../backend/', '../']) {
  const root = new URL(directory, import.meta.url);
  const example = await readFile(new URL('.env.example', root), 'utf8');
  const config = example.replace('REPLACE_WITH_48_RANDOM_BYTES_IN_HEX', randomBytes(48).toString('hex'));
  const name = directory.includes('backend') ? 'backend/.env' : '.env';
  try {
    await writeFile(new URL('.env', root), config, { flag: 'wx', mode: 0o600 });
    console.log('Created ' + name);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.log('Kept ' + name);
  }
}
