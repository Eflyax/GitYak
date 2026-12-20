import {describe, it, expect, beforeEach} from 'vitest';
import {useGitInstallation} from './useGitInstallation';

beforeEach(() => {
	useGitInstallation().dismiss();
});

describe('useGitInstallation', () => {
	it('starts closed', () => {
		expect(useGitInstallation().missing.value).toBe(false);
	});

	it('opens when git is not installed', async () => {
		const {check, missing} = useGitInstallation();

		expect(await check(async () => false)).toBe(false);
		expect(missing.value).toBe(true);
	});

	it('stays closed when git is installed', async () => {
		const {check, missing} = useGitInstallation();

		expect(await check(async () => true)).toBe(true);
		expect(missing.value).toBe(false);
	});

	it('closes when a later check finds git', async () => {
		const {check, missing} = useGitInstallation();

		await check(async () => false);
		await check(async () => true);

		expect(missing.value).toBe(false);
	});

	it('is not checking once the probe has answered', async () => {
		const {check, checking} = useGitInstallation();

		await check(async () => false);

		expect(checking.value).toBe(false);
	});
});
