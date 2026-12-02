// Usage of the desktop app from the gityak.com ping log, read from stdin:
//
//   ssh root@85.255.6.155 'zcat -f /var/log/gityak/ping.log*' | yarn usage
//
// Each install that has the statistics on pings once a day (packages/client/src/composables/
// useUsageStats.ts); the log (deploy/nginx-gityak.com.conf) holds no addresses.
import {RELEASE_PLATFORMS} from '../packages/protocol/src/releases';
import {countBy} from './downloads/downloadLog';
import {activeInstalls, byMonth, latestPerInstall, parsePings} from './usage/usageLog';

const chunks: Array<Buffer> = [];

for await (const chunk of process.stdin) {
	chunks.push(chunk as Buffer);
}

const pings = parsePings(Buffer.concat(chunks).toString('utf8'));

if (!pings.length) {
	console.log('No pings in the log yet.');
	process.exit(0);
}

const
	today = new Date().toISOString().slice(0, 10),
	label = (platform: string): string => {
		return RELEASE_PLATFORMS.find(p => p.platform === platform)?.label ?? platform;
	},
	table = (title: string, rows: Array<Array<string | number>>): void => {
		const width = Math.max(...rows.map(([name]) => String(name).length));

		console.log(`\n${title}`);

		for (const [name, ...counts] of rows) {
			console.log(`  ${String(name).padEnd(width)}  ${counts.map(c => String(c).padStart(7)).join('')}`);
		}
	},
	current = latestPerInstall(pings, today, 30),
	days = pings.map(p => p.day).sort();

console.log(`${pings.length} pings from ${days[0]} to ${days.at(-1)}, ${new Set(pings.map(p => p.installId)).size} installs in all`);
console.log(`  active today (UTC):  ${activeInstalls(pings, today, 1)}`);
console.log(`  active in 7 days:    ${activeInstalls(pings, today, 7)}`);
console.log(`  active in 30 days:   ${activeInstalls(pings, today, 30)}`);

table('Platform (installs active in 30 days)', countBy(current, p => label(p.platform)));
table('Version (installs active in 30 days)', countBy(current, p => p.version));
table('By month: active, new installs', byMonth(pings).map(m => [m.month, m.active, m.new]));
