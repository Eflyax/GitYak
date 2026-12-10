import {defineConfig} from 'vite';
import type {Plugin} from 'vite';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';

const currentDir = dirname(fileURLToPath(new URL(import.meta.url)));

// In production nginx serves /releases/ from the directory CI publishes to. The dev server
// answers it from dev-releases/ (sample manifests), so the download section can be worked on.
function devReleases(): Plugin {
	return {
		name: 'gityak-dev-releases',
		apply: 'serve',
		configureServer(server) {
			server.middlewares.use('/releases', (req, res, next) => {
				const file = join(currentDir, 'dev-releases', (req.url ?? '').split('?')[0]);

				if (!file.endsWith('.json') || !existsSync(file)) {
					next();

					return;
				}

				res.setHeader('Content-Type', 'application/json');
				res.end(readFileSync(file));
			});
		},
	};
}

// In production nginx serves /stats/logs/ from /var/log/gityak/ behind a password, with a JSON
// directory listing. The dev server answers it from dev-stats/ (sample logs), so the
// statistics page (stats/index.html) can be worked on.
function devStats(): Plugin {
	const folder = join(currentDir, 'dev-stats');

	return {
		name: 'gityak-dev-stats',
		apply: 'serve',
		configureServer(server) {
			server.middlewares.use('/stats/logs', (req, res, next) => {
				const name = decodeURIComponent((req.url ?? '/').split('?')[0].replace(/^\//, ''));

				if (!name) {
					res.setHeader('Content-Type', 'application/json');
					res.end(JSON.stringify(readdirSync(folder).map(file => ({
						name: file,
						type: 'file',
						size: statSync(join(folder, file)).size,
					}))));

					return;
				}

				const file = join(folder, name);

				if (name.includes('/') || !existsSync(file)) {
					next();

					return;
				}

				res.setHeader('Content-Type', 'text/plain');
				res.end(readFileSync(file));
			});
		},
	};
}

export default defineConfig({
	plugins: [devReleases(), devStats()],
	resolve: {
		alias: {
			'@git-yak/protocol': join(currentDir, '..', 'protocol', 'src', 'index.ts'),
		},
	},
	build: {
		target: 'es2022',
		rollupOptions: {
			input: {
				index: join(currentDir, 'index.html'),
				changelog: join(currentDir, 'changelog.html'),
				compare: join(currentDir, 'compare', 'index.html'),
				privacy: join(currentDir, 'privacy.html'),
				notFound: join(currentDir, '404.html'),
				stats: join(currentDir, 'stats', 'index.html'),
			},
		},
	},
	server: {
		host: 'localhost',
		port: 5180,
	},
});
