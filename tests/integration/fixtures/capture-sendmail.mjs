#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const chunks = [];

for await (const chunk of process.stdin) {
	chunks.push(chunk);
}

const directory = join(process.cwd(), 'mail');
await mkdir(directory, { recursive: true });
await writeFile(join(directory, `${Date.now()}-${randomUUID()}.eml`), Buffer.concat(chunks));
