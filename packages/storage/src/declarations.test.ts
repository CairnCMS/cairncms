import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, test } from 'vitest';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const tscPath = require.resolve('typescript/lib/tsc.js');
const typesNodeDir = dirname(require.resolve('@types/node/package.json'));

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'storage-consumer-'));
	mkdirSync(join(dir, 'node_modules', '@cairncms'), { recursive: true });
	mkdirSync(join(dir, 'node_modules', '@types'), { recursive: true });
	const installed = join(dir, 'node_modules', '@cairncms', 'storage');
	cpSync(join(packageRoot, 'package.json'), join(installed, 'package.json'));
	cpSync(join(packageRoot, 'dist'), join(installed, 'dist'), { recursive: true });
	symlinkSync(typesNodeDir, join(dir, 'node_modules', '@types', 'node'));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

test('the built declarations keep stream types for a consumer with default compiler settings', () => {
	writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');

	writeFileSync(
		join(dir, 'tsconfig.json'),
		JSON.stringify({
			compilerOptions: { module: 'NodeNext', target: 'ES2022', strict: true, skipLibCheck: true, noEmit: true },
			include: ['index.ts'],
		})
	);

	writeFileSync(
		join(dir, 'index.ts'),
		[
			"import type { Driver } from '@cairncms/storage';",
			'declare const driver: Driver;',
			'// @ts-expect-error A number is not a readable stream.',
			"await driver.write('file.txt', 42);",
			'',
		].join('\n')
	);

	const result = spawnSync(process.execPath, [tscPath, '-p', dir], { encoding: 'utf8' });

	expect(`${result.stdout}${result.stderr}`).toBe('');
	expect(result.status).toBe(0);
});
