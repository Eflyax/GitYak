import './styles/main.scss';
import {initConsent} from './consent';
import {BENCHMARK, CATEGORIES, CHECKED_ON, CLIENTS, NOTES} from './compare/data';
import {numberNotes} from './compare/model';
import {renderBenchmark, renderCompareTable, renderNotes} from './compare/render';
import {fetchLatestRelease, formatDate, formatSize} from './releases';

const noteNumbers = numberNotes(CATEGORIES, CLIENTS);

document.getElementById('compare-table')?.replaceChildren(renderCompareTable(CATEGORIES, CLIENTS, noteNumbers));
document.getElementById('compare-notes')?.replaceChildren(...renderNotes(NOTES, noteNumbers));
document.getElementById('benchmark')?.replaceChildren(...renderBenchmark(BENCHMARK, CLIENTS));
document.querySelectorAll('[data-checked-on]').forEach(node => {
	node.textContent = formatDate(CHECKED_ON);
});

// GitYak's own version and installer size come from the release manifest, so they never go
// stale; the values in data.ts stay when it cannot be read.
async function fillFromRelease(): Promise<void> {
	try {
		const release = await fetchLatestRelease();
		const installer = release.assets.find(asset => asset.platform === 'macos-arm64');

		document.querySelectorAll('[data-fill="gityak-version"]').forEach(node => {
			node.textContent = release.version;
		});

		if (installer) {
			document.querySelectorAll('[data-fill="gityak-size"]').forEach(node => {
				node.textContent = formatSize(installer.size);
			});
		}
	}
	catch {
		// Keep the values from data.ts.
	}
}

initConsent();
fillFromRelease();
