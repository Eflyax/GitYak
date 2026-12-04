import {defineConfig} from 'vitest/config';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {parseCargoVersion} from './packages/client/src/infrastructure/cargoVersion';

const
	currentDir = dirname(fileURLToPath(new URL(import.meta.url))),
	clientSrc = join(currentDir, 'packages', 'client', 'src');

// Mirrors the define in packages/client/vite.config.ts so specs that touch code compiled
// against __REMOTE_WORKER_VERSION__ (SshTunnelClient) or __APP_FLAVOR__ (spawnedGit) resolve
// them the same way the app does.
const remoteWorkerVersion = parseCargoVersion(
	readFileSync(join(currentDir, 'packages', 'remote-worker-rs', 'Cargo.toml'), 'utf8'),
);

export default defineConfig({
	define: {
		__REMOTE_WORKER_VERSION__: JSON.stringify(remoteWorkerVersion),
		__APP_FLAVOR__: JSON.stringify('tauri'),
	},
	resolve: {
		alias: {
			'@': clientSrc,
			'@git-yak/protocol': join(currentDir, 'packages', 'protocol', 'src', 'index.ts'),
		},
	},
	test: {
		environment: 'node',
		include: [
			'packages/client/src/**/*.spec.ts',
			'packages/client/scripts/**/*.spec.ts',
			'packages/protocol/src/**/*.spec.ts',
			'packages/server/src/**/*.spec.ts',
			'packages/website/src/**/*.spec.ts',
			'scripts/**/*.spec.ts',
		],
		coverage: {
			provider: 'v8',
			// text: a summary in the CI log; lcov: the report Codecov ingests (coverage/lcov.info).
			reporter: ['text', 'lcov'],
			// Only the source the specs exercise - the packages whose specs are included above,
			// minus the e2e workspace (its own Playwright runner) and the desktop shell's Rust.
			include: [
				'packages/client/src/**',
				'packages/client/scripts/**',
				'packages/protocol/src/**',
				'packages/server/src/**',
				'packages/website/src/**',
				'scripts/**',
			],
			// Never counted against coverage: the specs themselves, type-only declarations, and
			// build/config files that hold no runtime logic.
			exclude: [
				'**/*.spec.ts',
				'**/*.d.ts',
				'**/*.config.{ts,js}',
			],
		},
	},
});
