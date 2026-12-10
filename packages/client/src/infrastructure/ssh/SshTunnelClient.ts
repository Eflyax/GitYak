import {Command} from '@tauri-apps/plugin-shell';
import type {Child} from '@tauri-apps/plugin-shell';
import {invoke} from '@tauri-apps/api/core';
import type {IWsEvent} from '@git-yak/protocol';
import {WebSocketClient} from '../websocket/WebSocketClient';
import type {IGitProcess, ITransportClient} from '../ITransportClient';
import {runSpawnedGit, streamEncoding} from '../spawnedGit';
import {buildRemoteGitCommand} from './remoteGitCommand';
import {assertValidSshParams} from './sshParams';
import {ENetworkCommand} from '@/domain';
import {useActivityLog} from '@/composables/useActivityLog';
import {connectionStatusSink} from '@/composables/useConnectionStatus';
import type {ConnectionPhase, IConnectionStatusSink} from '@/composables/useConnectionStatus';

const REMOTE_BINARY_PATH = '~/.local/bin/gityak';
const REMOTE_WORKER_VERSION = __REMOTE_WORKER_VERSION__;
const FORCE_PROVISION = false;
// The tunnel is usually listening within a second; this only bounds how long a silently
// broken forward keeps the connect() call waiting before it reports a failure.
const TUNNEL_READY_TIMEOUT_MS = 15_000;

export class SshTunnelClient implements ITransportClient {
	private serverChild: Child | null = null;
	private tunnelChild: Child | null = null;
	private wsClient: WebSocketClient | null = null;
	private localPort = 0;
	// Per-session token the remote worker prints on its SERVER_READY line (over the authenticated
	// ssh channel) and then requires on the WebSocket, so another local user on a shared host who
	// reaches the worker's loopback port cannot drive it without the secret.
	private serverToken = '';
	private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
	private dead = false;
	private consecutiveHeartbeatFailures = 0;
	// Owned here, not by the inner client: connect() builds a fresh WebSocketClient, and each one
	// gets a single fan-out subscription into these sets, so listeners survive reconnects and
	// nothing accumulates on the inner clients.
	private readonly eventListeners = new Set<(event: IWsEvent) => void>();
	private readonly reconnectListeners = new Set<() => void>();
	onDead?: () => void;
	private readonly log = useActivityLog().addLog;
	// The provisioning step reached, while connect() runs.
	private connectPhase: ConnectionPhase | null = null;

	/**
	 * `reportStatus`: whether the provisioning steps and a failed connect take over the screen
	 * through the global connection status - only for the open project's connect. A connection
	 * made for the project manager (browsing, Open/Clone/Create) stays silent and is shown inline.
	 */
	constructor(
		private readonly host: string,
		private readonly sshPort: number,
		private readonly user: string,
		private readonly keyPath?: string,
		private reportStatus = true,
	) {
		// Reject any field that could be read by ssh/scp as an option (e.g. a user/host starting
		// with `-`) before it reaches the argument vector. This is the single chokepoint every
		// connection-creation path flows through, so it guards deep links and imports alike.
		assertValidSshParams(host, sshPort, user, keyPath);
	}

	private get cs(): IConnectionStatusSink {
		return connectionStatusSink(this.reportStatus);
	}

	/**
	 * A connection first made silently reports from now on - the open project uses it. Joined
	 * mid-connect, the screen picks the provisioning up at the step it has reached.
	 */
	enableStatusReporting(): void {
		if (this.reportStatus) return;

		this.reportStatus = true;
		this.wsClient?.setReportStatus(true);

		if (this.connectPhase) {
			this.cs.setConnectingTo(this.target);
			this.cs.setPhase(this.connectPhase);
		}
	}

	private get target(): string {
		return `${this.user}@${this.host}:${this.sshPort}`;
	}

	private setPhase(phase: ConnectionPhase): void {
		this.connectPhase = phase;
		this.cs.setPhase(phase);
	}

	async connect(): Promise<void> {
		this.cs.setConnectingTo(this.target);
		this.setPhase('connecting');
		this.log({type: 'ssh', status: 'info', direction: 'request', message: `Connecting to ${this.user}@${this.host}:${this.sshPort}`});

		try {
			const binaryPath = await invoke<string>('get_server_binary_path');

			this.setPhase('checking');
			await this.provision(binaryPath);

			const remotePort = await this.startServer();

			this.localPort = await invoke<number>('find_free_port');

			await this.createTunnel(remotePort);

			this.wsClient = new WebSocketClient(`ws://127.0.0.1:${this.localPort}`, this.serverToken, {reportStatus: this.reportStatus});
			this.wsClient.onEvent(event => {
				for (const listener of [...this.eventListeners]) {
					listener(event);
				}
			});
			this.wsClient.onReconnect(() => {
				for (const listener of [...this.reconnectListeners]) {
					listener();
				}
			});

			// createTunnel() only waits a fixed moment after `ssh -L` is spawned, which does not
			// prove the forward is listening. Returning here before the socket is really open
			// let the app's first commands race a connection-refused close that rejects them -
			// and a rejected `rev-parse` was then read as "this folder is not a git repository".
			await this.wsClient.waitUntilOpen(TUNNEL_READY_TIMEOUT_MS);

			this.startHeartbeat();
			this.connectPhase = null;
			this.cs.reset();
		}
		catch (err: unknown) {
			this.connectPhase = null;
			const msg = err instanceof Error ? err.message : String(err);
			this.log({type: 'ssh', status: 'error', direction: 'response', message: msg});
			this.cs.setError(msg);
			this.close();
			throw err;
		}
	}

	private async provision(binaryPath: string): Promise<void> {
		try {
			const remoteVer = await this.runSsh(
				`${REMOTE_BINARY_PATH} --version 2>/dev/null || echo NOT_INSTALLED`,
			);

			if (!FORCE_PROVISION && remoteVer.trim() === REMOTE_WORKER_VERSION) {
				this.log({type: 'ssh', status: 'info', direction: 'response', message: `Remote worker up-to-date (v${REMOTE_WORKER_VERSION})`});
				this.setPhase('starting');
				return;
			}

			this.log({type: 'ssh', status: 'info', direction: 'request', message: 'Uploading remote worker binary…'});
			this.setPhase('uploading');

			// Kill any stale process before overwriting - prevents "Text file busy"
			await this.killRemoteWorker();

			const localSize = await invoke<number>('get_file_size', {path: binaryPath});
			this.cs.setUploadTotal(localSize);
			this.cs.setUploadProgress(0);

			await this.runSsh('mkdir -p ~/.local/bin');
			await this.runScpWithProgress(binaryPath, '/tmp/gityak-upload', localSize);

			// Verify SCP actually created the file (SCP via SFTP can exit 0 without writing)
			const uploadedSize = await this.runSsh('stat -c%s /tmp/gityak-upload 2>/dev/null || echo 0');
			if (parseInt(uploadedSize.trim()) === 0) {
				throw new Error('SCP failed: /tmp/gityak-upload missing on remote after transfer');
			}

			await this.runSsh(`mv /tmp/gityak-upload ${REMOTE_BINARY_PATH} && chmod +x ${REMOTE_BINARY_PATH}`);

			const verifyOutput = await this.runSsh(
				`test -x ${REMOTE_BINARY_PATH} && file ${REMOTE_BINARY_PATH} | grep -q ELF && echo OK || echo EXEC_FAILED`,
			);
			if (verifyOutput.trim() !== 'OK') {
				const archInfo = await this.runSsh('uname -m 2>/dev/null || echo unknown').catch(() => 'unknown');
				throw new Error(`Binary not executable on remote (arch: ${archInfo.trim()}). Build the correct binary with: yarn build:remote-worker`);
			}

			this.log({type: 'ssh', status: 'success', direction: 'response', message: 'Remote worker provisioned'});
		}
		catch (err: unknown) {
			this.log({type: 'ssh', status: 'error', direction: 'response', message: err instanceof Error ? err.message : String(err)});
			throw err;
		}
	}

	private async startServer(): Promise<number> {
		this.setPhase('starting');
		this.log({type: 'ssh', status: 'info', direction: 'request', message: `Starting remote worker on ${this.host}`});

		// Kill any stale instance - needed when version matched and upload was skipped
		await this.killRemoteWorker();
		await new Promise(r => setTimeout(r, 500));

		return new Promise((resolve, reject) => {
			let settled = false;
			const timeoutId = setTimeout(() => {
				if (!settled) {
					settled = true;
					const err = new Error('Server startup timeout (30s)');
					this.log({type: 'ssh', status: 'error', direction: 'response', message: err.message});
					reject(err);
				}
			}, 30_000);

			const cmd = Command.create('ssh', this.buildSshArgs(
				`ONESHOT=1 PORT=0 ${REMOTE_BINARY_PATH}`,
			));

			cmd.stdout.addListener('data', (line: string) => {
				const m = /SERVER_READY\|PORT:(\d+)(?:\|TOKEN:([0-9a-f]+))?/.exec(line);
				if (m && !settled) {
					settled = true;
					clearTimeout(timeoutId);
					const port = Number(m[1]);
					this.serverToken = m[2] ?? '';
					this.log({type: 'ssh', status: 'success', direction: 'response', message: `Remote worker ready on port ${port}`});
					resolve(port);
				}
			});

			cmd.stderr.addListener('data', (line: string) => {
				const trimmed = line.trim();
				if (trimmed) {
					this.log({type: 'ssh', status: 'error', direction: 'response', message: `[remote] ${trimmed}`});
				}
			});

			cmd.on('close', ({code}: {code: number | null}) => {
				if (code !== 0 && code !== null && !settled) {
					settled = true;
					clearTimeout(timeoutId);
					const err = new Error(`Remote worker exited with code ${code}`);
					this.log({type: 'ssh', status: 'error', direction: 'response', message: err.message});
					reject(err);
				}
			});

			cmd.spawn()
				.then(child => { this.serverChild = child; })
				.catch(err => {
					if (!settled) {
						settled = true;
						clearTimeout(timeoutId);
						this.log({type: 'ssh', status: 'error', direction: 'response', message: err instanceof Error ? err.message : String(err)});
						reject(err);
					}
				});
		});
	}

	private createTunnel(remotePort: number): Promise<void> {
		this.setPhase('tunneling');
		this.log({type: 'ssh', status: 'info', direction: 'request', message: `Creating SSH tunnel :${this.localPort} → :${remotePort}`});

		return new Promise((resolve, reject) => {
			const args = [
				'-p', String(this.sshPort),
				'-o', 'BatchMode=yes',
				'-o', 'StrictHostKeyChecking=accept-new',
				'-o', 'ExitOnForwardFailure=yes',
				...(this.keyPath ? ['-i', this.keyPath] : []),
				'-L', `${this.localPort}:127.0.0.1:${remotePort}`,
				'-N',
				// User via `-l` and host as its own argument: neither is ever concatenated into a
				// token that ssh could parse as an option (both are validated in the constructor).
				'-l', this.user,
				this.host,
			];

			Command.create('ssh', args).spawn()
				.then(child => {
					this.tunnelChild = child;
					setTimeout(() => {
						this.log({type: 'ssh', status: 'success', direction: 'response', message: 'SSH tunnel established'});
						resolve();
					}, 800);
				})
				.catch(err => {
					this.log({type: 'ssh', status: 'error', direction: 'response', message: err instanceof Error ? err.message : String(err)});
					reject(err);
				});
		});
	}

	private killRemoteWorker(): Promise<void> {
		// Kill by PID file - reliable, no dependency on process name matching
		const cmd = 'pid=$(cat /tmp/gityak.pid 2>/dev/null); [ -n "$pid" ] && kill "$pid" 2>/dev/null; rm -f /tmp/gityak.pid; true';
		return Command.create('ssh', this.buildSshArgs(cmd))
			.execute()
			.then(() => {})
			.catch(() => {});
	}

	isAlive(): boolean {
		return !this.dead && this.wsClient?.isOpen() === true;
	}

	private startHeartbeat(): void {
		this.heartbeatTimer = setInterval(() => {
			this.wsClient?.call(ENetworkCommand.Heartbeat, {})
				.then(() => { this.consecutiveHeartbeatFailures = 0; })
				.catch(() => {
					this.consecutiveHeartbeatFailures++;
					if (this.consecutiveHeartbeatFailures >= 3) {
						this.dead = true;
						if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
						this.heartbeatTimer = null;
						this.onDead?.();
					}
				});
		}, 10_000);
	}

	// Cancelling kills the local ssh; the remote git then dies on SIGPIPE and cleans up itself.
	spawnGit(repoPath: string, args: Array<string>, onOutput: (line: string) => void): IGitProcess {
		const remoteCmd = buildRemoteGitCommand(repoPath, args);

		return runSpawnedGit(async () => Command.create('ssh', this.buildSshArgs(remoteCmd), {encoding: streamEncoding()}), onOutput);
	}

	private buildSshArgs(remoteCmd: string): string[] {
		return [
			'-p', String(this.sshPort),
			// Forward the local ssh-agent so the remote-worker (and the git it
			// spawns) can authenticate to upstreams using locally loaded keys.
			'-A',
			'-o', 'ForwardAgent=yes',
			'-o', 'BatchMode=yes',
			'-o', 'StrictHostKeyChecking=accept-new',
			'-o', 'SendEnv=NONE',
			...(this.keyPath ? ['-i', this.keyPath] : []),
			// User via `-l` and host as its own argument, so neither can be read as an ssh option.
			'-l', this.user,
			this.host,
			remoteCmd,
		];
	}

	private async runSsh(cmd: string): Promise<string> {
		this.log({type: 'ssh', status: 'info', direction: 'request', message: `ssh: ${cmd}`});
		const r = await Command.create('ssh', this.buildSshArgs(cmd)).execute();
		if (r.code !== 0) {
			const detail = r.stderr?.trim() || `exit ${r.code}`;
			this.log({type: 'ssh', status: 'error', direction: 'response', message: `ssh error (${r.code}): ${detail}`});
			throw new Error(detail);
		}
		this.log({type: 'ssh', status: 'success', direction: 'response', message: `ssh ok: ${r.stdout.trim().slice(0, 120)}`});
		return r.stdout;
	}

	/** Like runSsh but without activity log - used for progress polling */
	private async execSsh(cmd: string): Promise<string> {
		const r = await Command.create('ssh', this.buildSshArgs(cmd)).execute();
		if (r.code !== 0) throw new Error(r.stderr?.trim() || `exit ${r.code}`);
		return r.stdout;
	}

	private async runScpWithProgress(localPath: string, remotePath: string, localSize: number): Promise<void> {
		const args = [
			'-P', String(this.sshPort),
			'-o', 'BatchMode=yes',
			'-o', 'StrictHostKeyChecking=accept-new',
			...(this.keyPath ? ['-i', this.keyPath] : []),
			localPath,
			`${this.user}@${this.host}:${remotePath}`,
		];

		let pollInterval: ReturnType<typeof setInterval> | null = null;
		let done = false;

		const scpPromise = Command.create('scp', args).execute();

		if (localSize > 0) {
			const CHUNK = 1 * 1024 * 1024;

			pollInterval = setInterval(async () => {
				if (done) return;
				try {
					const remoteSizeStr = await this.execSsh(`stat -c%s ${remotePath} 2>/dev/null || echo 0`);
					const remoteSize = parseInt(remoteSizeStr) || 0;
					const rounded = Math.floor(remoteSize / CHUNK) * CHUNK;
					const pct = Math.min(Math.floor(rounded / localSize * 100), 99);
					this.cs.setUploadProgress(pct);
				}
				catch {
					// ignore polling errors
				}
			}, 1000);
		}

		try {
			const r = await scpPromise;
			if (r.code !== 0) throw new Error(r.stderr || 'SCP failed');
		}
		finally {
			done = true;
			if (pollInterval !== null) clearInterval(pollInterval);
		}

		this.cs.setUploadProgress(100);
	}

	call(command: ENetworkCommand, payload: Record<string, unknown>): Promise<unknown> {
		if (!this.wsClient) return Promise.reject(new Error('Not connected'));
		return this.wsClient.call(command, payload);
	}

	onEvent(callback: (event: IWsEvent) => void): () => void {
		this.eventListeners.add(callback);

		return () => {
			this.eventListeners.delete(callback);
		};
	}

	onReconnect(callback: () => void): () => void {
		this.reconnectListeners.add(callback);

		return () => {
			this.reconnectListeners.delete(callback);
		};
	}

	close(): void {
		this.log({type: 'ssh', status: 'info', direction: 'request', message: `Disconnecting from ${this.host}`});
		if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
		this.wsClient?.close();
		this.tunnelChild?.kill();
		this.serverChild?.kill();
		this.heartbeatTimer = null;
		this.wsClient = null;
		this.tunnelChild = null;
		this.serverChild = null;
	}
}
