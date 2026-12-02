import {describe, expect, it} from 'vitest';
import type {IAvailableUpdate, TUpdateInstall} from './updates';
import {updateButton} from './updateButton';

function release(install: TUpdateInstall = {kind: 'plugin'}): IAvailableUpdate {
	return {version: '2.6.0', notes: '', downloadUrl: 'https://gityak.com/#download', releaseNotesUrl: '', install};
}

describe('updateButton', () => {
	it('is hidden while there is no update', () => {
		expect(updateButton(null, {phase: 'idle'})).toBeNull();
	});

	it('offers the update, then follows its download, restart and install', () => {
		expect(updateButton(release(), {phase: 'idle'})?.label).toBe('Update to 2.6.0');
		expect(updateButton(release(), {phase: 'downloading', downloaded: 25, total: 100})).toMatchObject({label: 'Downloading 25 %', busy: true});
		expect(updateButton(release(), {phase: 'downloading', downloaded: 25, total: null})?.label).toBe('Downloading…');
		expect(updateButton(release(), {phase: 'ready'})).toMatchObject({label: 'Restart to update', busy: false});
		expect(updateButton(release(), {phase: 'installing'})).toMatchObject({label: 'Installing…', busy: true});
	});

	it('offers a retry after a failure, with the reason as its tooltip', () => {
		expect(updateButton(release(), {phase: 'failed', message: 'Signature mismatch'}))
			.toEqual({label: 'Retry update', title: 'Signature mismatch', busy: false, failed: true});
	});

	it('offers the download when the build cannot update itself', () => {
		expect(updateButton(release({kind: 'none'}), {phase: 'idle'})?.label).toBe('Download 2.6.0');
	});
});
