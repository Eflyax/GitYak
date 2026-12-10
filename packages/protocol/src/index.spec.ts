import {describe, expect, it} from 'vitest';
import {ENetworkCommand, isAuthRequest, isErrorResponse, isPtyStrippedEnv, isPtyDataEvent, isPtyExitEvent, isRepoChangedEvent, isSuccessResponse, isWsEvent} from './index';

describe('ENetworkCommand', () => {
	it('pins the wire values the Rust worker matches on', () => {
		expect(ENetworkCommand.GitCall).toBe('gitCall');
		expect(ENetworkCommand.ReadFile).toBe('readFile');
		expect(ENetworkCommand.ReadBlob).toBe('readBlob');
		expect(ENetworkCommand.WriteFile).toBe('writeFile');
		expect(ENetworkCommand.BrowseFiles).toBe('browseFiles');
		expect(ENetworkCommand.Heartbeat).toBe('heartbeat');
		expect(ENetworkCommand.SshAgentInit).toBe('sshAgentInit');
	});
});

describe('isErrorResponse', () => {
	it('narrows an error frame', () => {
		expect(isErrorResponse({requestId: '1', status: 'error', message: 'nope'})).toBe(true);
	});

	it('narrows an error frame without a requestId', () => {
		expect(isErrorResponse({status: 'error', message: 'nope'})).toBe(true);
	});

	it('rejects a success frame', () => {
		expect(isErrorResponse({requestId: '1', status: 'success'})).toBe(false);
	});

	it('rejects null', () => {
		expect(isErrorResponse(null)).toBe(false);
	});

	it('rejects undefined', () => {
		expect(isErrorResponse(undefined)).toBe(false);
	});

	it('rejects a non-object', () => {
		expect(isErrorResponse('error')).toBe(false);
		expect(isErrorResponse(42)).toBe(false);
	});

	it('rejects an object with no status', () => {
		expect(isErrorResponse({requestId: '1', message: 'nope'})).toBe(false);
	});

	it('rejects an error frame whose message is not a string', () => {
		expect(isErrorResponse({requestId: '1', status: 'error', message: 42})).toBe(false);
		expect(isErrorResponse({requestId: '1', status: 'error'})).toBe(false);
	});
});

describe('isSuccessResponse', () => {
	it('narrows a success frame', () => {
		expect(isSuccessResponse({requestId: '1', status: 'success'})).toBe(true);
	});

	it('narrows a success frame carrying data', () => {
		expect(isSuccessResponse({requestId: '1', status: 'success', data: {branches: []}})).toBe(true);
	});

	it('rejects an error frame', () => {
		expect(isSuccessResponse({requestId: '1', status: 'error', message: 'nope'})).toBe(false);
	});

	it('rejects null', () => {
		expect(isSuccessResponse(null)).toBe(false);
	});

	it('rejects undefined', () => {
		expect(isSuccessResponse(undefined)).toBe(false);
	});

	it('rejects a non-object', () => {
		expect(isSuccessResponse('success')).toBe(false);
	});

	it('rejects an object with no status', () => {
		expect(isSuccessResponse({requestId: '1'})).toBe(false);
	});

	it('rejects a success frame with no requestId', () => {
		expect(isSuccessResponse({status: 'success'})).toBe(false);
	});
});

describe('isAuthRequest', () => {
	it('accepts a well-formed auth frame', () => {
		expect(isAuthRequest({type: 'auth', token: 'abc'})).toBe(true);
	});

	it('rejects a missing token', () => {
		expect(isAuthRequest({type: 'auth'})).toBe(false);
	});

	it('rejects a non-string token', () => {
		expect(isAuthRequest({type: 'auth', token: 42})).toBe(false);
	});

	it('rejects another frame type', () => {
		expect(isAuthRequest({type: 'event', event: 'repoChanged', paths: []})).toBe(false);
	});

	it('rejects null and non-objects', () => {
		expect(isAuthRequest(null)).toBe(false);
		expect(isAuthRequest('auth')).toBe(false);
	});
});

describe('isRepoChangedEvent', () => {
	it('accepts a well-formed event frame', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: ['a.txt']})).toBe(true);
	});

	it('accepts an empty paths array', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: []})).toBe(true);
	});

	it('rejects a non-array paths', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: 'a.txt'})).toBe(false);
	});

	it('rejects an unknown event name', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'somethingElse', paths: []})).toBe(false);
	});

	it('does not mistake a response frame for an event', () => {
		expect(isRepoChangedEvent({requestId: '1', status: 'success'})).toBe(false);
	});

	it('rejects paths containing a non-string', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: ['a.txt', 42]})).toBe(false);
	});

	it('rejects paths containing null', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: [null]})).toBe(false);
	});

	it('rejects paths containing an object', () => {
		expect(isRepoChangedEvent({type: 'event', event: 'repoChanged', paths: [{}]})).toBe(false);
	});
});

describe('ws events', () => {
	const
		data = {type: 'event', event: 'ptyData', ptyId: 'a', data: 'aGk='},
		exit = {type: 'event', event: 'ptyExit', ptyId: 'a', code: 0},
		changed = {type: 'event', event: 'repoChanged', paths: []};

	it('names the four pty commands', () => {
		expect(ENetworkCommand.PtySpawn).toBe('ptySpawn');
		expect(ENetworkCommand.PtyWrite).toBe('ptyWrite');
		expect(ENetworkCommand.PtyResize).toBe('ptyResize');
		expect(ENetworkCommand.PtyKill).toBe('ptyKill');
	});

	it('isPtyDataEvent accepts a well-formed frame', () => {
		expect(isPtyDataEvent(data)).toBe(true);
	});

	it('isPtyDataEvent rejects a missing or non-string data and ptyId', () => {
		expect(isPtyDataEvent({type: 'event', event: 'ptyData', ptyId: 'a'})).toBe(false);
		expect(isPtyDataEvent({...data, data: 1})).toBe(false);
		expect(isPtyDataEvent({...data, ptyId: undefined})).toBe(false);
	});

	it('isPtyExitEvent accepts a numeric or null code', () => {
		expect(isPtyExitEvent(exit)).toBe(true);
		expect(isPtyExitEvent({...exit, code: null})).toBe(true);
	});

	it('isPtyExitEvent rejects a string code, a missing code and a bad ptyId', () => {
		expect(isPtyExitEvent({...exit, code: '0'})).toBe(false);
		expect(isPtyExitEvent({type: 'event', event: 'ptyExit', ptyId: 'a'})).toBe(false);
		expect(isPtyExitEvent({...exit, ptyId: 3})).toBe(false);
	});

	it('isWsEvent accepts all three kinds', () => {
		expect(isWsEvent(data)).toBe(true);
		expect(isWsEvent(exit)).toBe(true);
		expect(isWsEvent(changed)).toBe(true);
	});

	it('isWsEvent rejects an unknown event, a malformed event and a response frame', () => {
		expect(isWsEvent({type: 'event', event: 'other'})).toBe(false);
		expect(isWsEvent({type: 'event', event: 'ptyData', ptyId: 'a'})).toBe(false);
		expect(isWsEvent({requestId: '1', status: 'success'})).toBe(false);
		expect(isWsEvent(null)).toBe(false);
	});

	it('keeps each guard false for the other kinds', () => {
		expect(isRepoChangedEvent(data)).toBe(false);
		expect(isRepoChangedEvent(exit)).toBe(false);
		expect(isPtyDataEvent(exit)).toBe(false);
		expect(isPtyExitEvent(data)).toBe(false);
	});
});

describe('isPtyStrippedEnv', () => {
	it('strips the worker and server settings', () => {
		['PORT', 'ONESHOT', 'GITYAK_TOKEN', 'GITYAK_TERMINAL', 'GITYAK_HOST', 'GITYAK_ALLOWED_ORIGINS'].forEach(name => {
			expect(isPtyStrippedEnv(name)).toBe(true);
		});
	});

	it('keeps what the shell needs', () => {
		['SSH_AUTH_SOCK', 'SHELL', 'HOME', 'PATH', 'LANG', 'TERM', 'PORTAL', 'MY_PORT', 'gityak_x'].forEach(name => {
			expect(isPtyStrippedEnv(name)).toBe(false);
		});
	});
});
