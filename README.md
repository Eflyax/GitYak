<div align="center">
	<h1>GitYak</h1>
	<img alt="Logo" src="assets/icon.svg" width="200" />
	<h2>Cross-platform GUI for Git.</h2>
	<p><a href="https://gityak.com">gityak.com</a> · <a href="https://gityak.com/#download">Download</a> · <a href="https://gityak.com/changelog.html">Changelog</a></p>
	<p>
		<a href="https://github.com/Eflyax/GitYak/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Eflyax/GitYak/actions/workflows/ci.yml/badge.svg" /></a>
		<a href="https://codecov.io/gh/Eflyax/GitYak"><img alt="Coverage" src="https://codecov.io/gh/Eflyax/GitYak/graph/badge.svg" /></a>
		<a href="https://github.com/Eflyax/GitYak/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/Eflyax/GitYak" /></a>
		<a href="https://github.com/Eflyax/GitYak/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Eflyax/GitYak/total" /></a>
		<a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/Eflyax/GitYak" /></a>
		<img alt="Platforms: macOS, Windows, Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-blue" />
	</p>
</div>


About
---------------

Born out of necessity.

Like many of you, I love the visual workflow of tools like GitKraken. But I faced a major limitation: the inability to work on remote servers. I watched a feature request for this functionality gather dust [for 5 years and almost ~~500 votes~~ **600 votes**](https://feedback.gitkraken.com/suggestions/223779/repository-management-on-remote-machine-using-ssh-connection)... it is still "Under consideration" 😴

Enough was enough. I decided to stop waiting and start building. This project is the result-a modern, web-based Git GUI designed from the ground up to handle both local and remote repositories seamlessly.


Built-in terminal
---------------

GitYak has a terminal panel (toolbar button or Ctrl+`) that opens your login shell in the repository. In the desktop app and for SSH projects it works out of the box: the shell runs where the repository lives.

When GitYak runs through the standalone server in a browser, the terminal is off by default, because anyone with the server token would get a full shell on that machine. Start the server with `GITYAK_TERMINAL=1` to enable it. The server speaks plain `ws://`, so combining that with a non-loopback `GITYAK_HOST` exposes the shell (and the token) to the network unencrypted; keep the default `127.0.0.1`, or put the server behind a TLS proxy or an SSH tunnel.


Undo / Redo
---------------

The toolbar Undo and Redo buttons (also in the command palette; Cmd+Z / Shift+Cmd+Z on macOS, Ctrl+Z / Ctrl+Shift+Z elsewhere) revert the last action made in GitYak: creating, deleting and renaming branches, checkout, creating and deleting tags, commit and amend, reset (soft, mixed, hard), squash, cherry-pick, revert, merge, rebase, pull (the local part), stash save/pop/apply/drop, and discarding a file, a hunk or all changes. Hard reset and discards keep your uncommitted work, so Undo brings it back. In text fields, the editor and the terminal the shortcut keeps its normal text-undo behaviour.

Not covered: push, fetch, deleting remote branches or tags, and stage/unstage. While a merge, rebase or cherry-pick is stopped on conflicts, Undo is disabled; once it finishes, the whole operation is one undo step, and Abort discards it.

If the repository changes outside GitYak (terminal, another client), the history is cleared and the buttons turn grey. Undo asks before replacing uncommitted changes. The history is per open project and does not survive switching projects or restarting.


Releasing
---------------

```sh
yarn release 2.1.0          # sets the version everywhere, commits, creates the annotated tag v2.1.0
git push --follow-tags      # GitHub Actions builds every installer and publishes it to gityak.com
```

The tag message becomes the release notes, shown on the website and in the app's update notice.
Tags with a pre-release suffix (`v2.1.0-beta.1`) are published but never offered as an update.
The workflow needs the repository secrets `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`.
