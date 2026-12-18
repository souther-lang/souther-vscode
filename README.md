# Souther for VS Code

Language support for [Souther](https://github.com/souther-lang/souther) (`.sou`): the language server,
syntax highlighting, and the Java runtime the server needs.

Install the extension and open a `.sou` file. Nothing else is required — if the machine has no Java
the server runs on (25 for Souther 0.5), the extension offers to download one and uses it only for
Souther. Which Java that is, and the flags the JVM is started with, are read from the server's jar
(`META-INF/souther/tooling.json`), so they are always the ones the server was built for. The status bar shows the
server starting and turns into a check when it is ready; clicking it opens the log.

## What you get

Diagnostics, the document outline, hover, go-to-definition, find-references, rename, name
completion, quick-fix code actions, formatting, and semantic tokens. The tokens read the concrete
syntax tree, so a type name and a value are coloured differently even though Souther identifiers are
not capitalised.

The TextMate grammar is generated from the compiler's lexer, so highlighting keeps up with the
language on its own.

### What the rows cover

Turn `souther.adequacy` on and each behavior carries a line saying how much of it the `example` rows
pin down — the same figures `souther examples` reports, where the behavior is being written rather
than in a terminal window. On a behavior the rows fall short of, a code action writes the ones
nothing covers: the block `souther examples --generate --boundaries` prints, put at the end of the
file, commented out, with each answer left as a hole for you to fill in.

It is off by default because of what it costs: the rows are run to find out where they go.

## Settings

| Setting | What it does |
| --- | --- |
| `souther.adequacy` | How much of what the `example` rows cover to measure: `off` (the default), `witness`, or `all`. Off, nothing is measured and neither the lens nor the offer below appears. `witness` reads what the compile already ran; `all` generates a second set of classes and runs every row again, on every change. The server reads this when it starts, so changing it restarts the server. |
| `souther.server.java` | The `java` to launch the server with. Leave empty to use a Java new enough for the server from `JAVA_HOME` or the `PATH`, or one the extension downloaded. When this points at something too old, the extension says so instead of quietly using another runtime. |
| `souther.server.jar` | A different `souther-lsp.jar` — for running a build of the server you made yourself. Defaults to the bundled one. The Java it needs and the flags it is started with are read from this jar too. |

A relative path in either setting is read against the first folder of the workspace, and refused
when there is no such folder on this machine. A `souther.server.java` with no directory in it, such
as `java`, is looked up on the `PATH` as the OS looks up a command. The server runs in the
extension's own storage, never in the workspace, so on Windows, which looks in the current
directory before the `PATH`, a `java.exe` a workspace holds is not run for it. Changing either
setting, or which folder is first, restarts the server.

Two commands: `Souther: Restart Language Server` and `Souther: Show Output`.

### Where the downloaded runtime goes

Into the extension's global storage, as `jre-<version>`. It is a Temurin build from
[Adoptium](https://adoptium.net/), verified against the checksum the API reports — one the API states no checksum for is not used — and nothing else
on the machine sees it. Deleting the directory makes the extension offer the download again.

If the download cannot go through — a proxy, say — the output channel prints the URL and how to
point `souther.server.java` at a runtime you install yourself.

## Building it

The language server jar and the TextMate grammar are build outputs of the
[compiler repository](https://github.com/souther-lang/souther), so they are not committed here. Fetch
them from the release named by `southerVersion` in `package.json`; each is checked against the
release's `SHA256SUMS` before it is put in place:

```sh
npm install
npm run fetch      # → server/souther-lsp.jar, syntaxes/souther.tmLanguage.json
npm test
```

Then open this folder in VS Code and press F5 for an Extension Development Host, or
`npx @vscode/vsce package` for a VSIX.

While changing the language and the extension together, build the server from a checkout and copy
from it instead of downloading:

```sh
cd ../souther && mvn -pl souther-lsp -am package -DskipTests
cd ../souther-vscode && SOUTHER_LOCAL=../souther npm run fetch
```

### Layout

- `src/extension.js` — activation, the client, and the wiring
- `src/java.js` — which `java` runs the server. No VS Code API, so the resolution order is testable
- `src/tooling.js` — what the server's jar says a JVM needs, read out of the jar
- `src/download.js` — the Adoptium query, the download, and unpacking
- `src/status.js` — the status bar item and the output channel
- `scripts/fetch-artifacts.mjs` — puts the jar and the grammar in place

## Releasing

Push a `v*` tag. The workflow fetches the artifacts, packages the VSIX, attaches it to the GitHub
Release, and then publishes to Open VSX (with the `OVSX_PAT` secret). Open VSX refuses a second
publish of a version, so it goes last, and the release never has its VSIX replaced by other bytes:
a package made again differs in the times its zip records. A run that stops before the release
has the VSIX can be run again whole. Once the release has it, run only the failed jobs of the run
that attached it, which reuse the package that run made; running all of them again, or another
run, stops at attaching. Running all of them again also replaces that run's package with the one
it made again. After that, or once the artifact has expired, the package that run made is gone:
publish the release's `.vsix` to Open VSX by hand, from this repository with the `ovsx` its lock
file pins:

```sh
npm ci --ignore-scripts
OVSX_PAT=<token> npx --no -- ovsx publish --packagePath <the release's .vsix>
```

ovsx reads the token from `OVSX_PAT` itself. Do not also pass `--pat "$OVSX_PAT"` on the same
line: the shell expands that before it sets the variable, so it would pass an empty token.

The release is published only once it holds the VSIX with the bytes of the run that attached it
(`scripts/attach-to-release.sh`): a draft holding other bytes stays a draft, and the run stops.

Publishing to the Visual Studio Marketplace is manual: download the `.vsix` from the release and
upload it under the publisher at <https://marketplace.visualstudio.com/manage>. A manual upload
needs neither a Personal Access Token nor an Azure subscription — both are only required for the
`vsce publish` CLI.

## License

EPL-2.0, the same as the language. See [LICENSE](LICENSE).
