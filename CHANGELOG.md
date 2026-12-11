# Changelog

All notable changes to Synlexa Studio are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.8] - 2026-12-11

### Fixed & Added
- **Shared `.synlexa.com` Session & Direct Magic-Link Launch (`worker/index.ts`)**: The `studio.synlexa.com` backend gate now accepts the shared `.synlexa.com` `synlexa_session` HTTP-only cookie (verified server-side against Core `/v1/me`) in addition to Studio PKCE tokens, eliminating redirect loops for already-signed-in users.
- **Inline Passwordless Magic-Link Sign-In on `studio.synlexa.com` (`worker/index.ts`)**: Unauthenticated `studio.synlexa.com` visitors can request a magic sign-in link directly from the `401` sign-in card via `POST /auth/magic-link/request`, and `/auth/magic-link` + `/auth/magic-link/confirm` set a `.synlexa.com` session cookie directly before opening Studio.

## [0.4.7] - 2026-12-11

### Added & Changed
- **Backend-Enforced Auth Gate on `studio.synlexa.com` (`worker/index.ts`, `wrangler.example.jsonc`)**: Configured `run_worker_first: true` so the Cloudflare Worker verifies HTTP-only session cookies against Synlexa Core `/v1/me` on every route before serving HTML, JS bundles, Wasm kernels, fixtures, or `/__cloud/*` proxies. Unauthenticated requests receive HTTP `401` (server-rendered passwordless magic-link sign-in gate HTML for browser navigation; `401` JSON for asset/API paths), while `/health` and `/releases/*` stay public.
- **Same-Origin Cloud Gateway Integration (`studioAuth.ts`, `studioEntitlements.ts`, `aiProviders.ts`, `studioTokens.ts`)**: Studio Web automatically detects active gateway sessions via `/__cloud/session` and routes Synlexa Cloud entitlements, assistant calls, and sign-out through HTTP-only session proxies without exposing tokens in browser storage.
- **Easy 3D Studio UI/UX (`App.tsx`, `MolStarViewport.tsx`, `EditorArea.tsx`)**: Added a compact 3D Model/Library switcher dropdown (switch out of Carbonic Anhydrase in one click), quick PDB/UniProt ID fetch input, multi-layer visibility & removal manager drawer, three-zone drag-and-drop viewport overlay (Reference, Comparison, or +3D Layer), and a `+ Screen` tab-strip menu (open or side-split any tool).

## [0.4.6] - 2026-12-11

### Added
- **Synlexa Cloud CLI & Token Refresh (`studio-cli`, `studioTokens.ts`, `studioEntitlements.ts`)**: Added `studio-cli login` (OAuth 2.0 + PKCE loopback & RFC 8628 `--device`), `whoami`, `usage`, `upgrade`, and `logout` commands with OS keychain storage, plus automatic cross-tab Web Lock token refresh and plan/usage/model-allowance display in Studio Settings.
- **Native macOS WKWebView Auth Relay (`apps/desktop/native`, `studioAuth.ts`)**: Sign-in/sign-up now opens in the user's default browser (or a regular new browser tab on web) and relays back via `/auth/native-callback` + `/__studio/auth-relay`, supporting full account creation and email verification.
- **AlphaFold Kinome EMBL-EBI Connector (`databaseConnector.ts`, `DatabaseExplorerModal.tsx`)**: Query EMBL-EBI's AlphaFold Kinome REST endpoints (`api/kinase-annotations`, `api/kinase-summary`, `api/kinase-substrates`) for `pSer`/`pThr` ETD@10 predictions with strict `CC BY-NC 4.0` provenance and direct 3D AlphaFold model import.

### Fixed & Changed
- **Plan-Gated Synlexa Cloud Model Picker (`aiProviders.ts`, `SettingsView.tsx`)**: Restricted `AI_PROVIDERS.synlexa.models` to active tiered cloud models and dynamically surfaces plan allowances (`Upgrade plan to use`) in Settings, plus fixed the OpenAI BYOK label in Account data privacy summary.
- **Parameterized DAG-Wired Nextflow & Snakemake Exports (`workflowEngine.ts`)**: Replaced placeholder `echo` commands with real `studio-cli`, `vina`, `openmm_md`, `boltz`, `run_inference.py`, and `pyscf_qm` pipeline steps wired along actual DAG edges.
- **Python SDK Loopback Proxy Bypass (`bindings/python/synlexa_sdk/client.py`)**: `ComputeNodeClient` now bypasses `HTTP_PROXY` for `127.0.0.1`, `localhost`, and `::1` compute endpoints.

## [0.4.5] - 2026-11-16

### Fixed
- **macOS Keychain prompt on every launch**: The API-key vault now stores its AES master key as raw bytes in IndexedDB instead of a structured-cloned `CryptoKey`, so WKWebView no longer creates the "Synlexa Studio WebCrypto Master Key" Keychain item. API keys saved with earlier versions must be re-entered once.

## [0.4.4] - 2026-11-16

### Added
- **npm v12+ First-Launch Desktop Icon Setup (`ensureStudioDesktopSetup`)**: Automatically provisions the SHA-256-verified native desktop runtime and Desktop / Applications / Start Menu shortcut on first GUI launch in `bin/synlexa-studio.mjs` (in addition to `postinstall.mjs` and `synlexa-studio install-desktop`), ensuring Desktop icons work even when npm v12 disables lifecycle scripts by default (`allowScripts: false`).

### Changed
- **npm OIDC Trusted Publishing (`release.yml`)**: Upgraded `publish-release` to Node 24 (`id-token: write`) with clean OIDC Trusted Publishing for `https://registry.npmjs.org` (eliminating `NPM_TOKEN` / 2FA-bypass secrets) and normalized `repository.url` to `git+https://github.com/Synlexa/synlexa-studio.git`.
- **Direct `npm install -g @synlexa/studio` Docs**: Updated `README.md`, `docs/installation.md`, and package READMEs now that `@synlexa/studio` and `@synlexa/wasm-bridge` are live on `npmjs.org`.

## [0.4.3] - 2026-11-16

### Changed
- **Simplified npm & GitHub Packages UX (`@synlexa/studio` & `@synlexa/wasm-bridge` only)**: Removed the 6 OS/CPU helper npm packages (`@synlexa/studio-darwin-*`, `linux-*`, `win32-*`) from the release matrix so users only see `@synlexa/studio` (all-in-one desktop app for macOS, Windows & Linux) and `@synlexa/wasm-bridge` (JS/TS SDK), each with dedicated plain-English install instructions (`packaging/npm/synlexa-studio/README.md`, `bindings/wasm/README.md`).
- **SHA-256 Verified Runtime Auto-Install in `postinstall.mjs`**: Global `@synlexa/studio` npm installs now automatically fetch and verify the native desktop binary for macOS/Windows/Linux against `SHA256SUMS.txt` (falling back gracefully to the bundled Wasm/Web runtime offline) before creating the Desktop & Applications/Start Menu icon.

## [0.4.2] - 2026-11-16

### Added
- **GitHub Packages npm Registry Publishing (`@synlexa/studio`, `@synlexa/wasm-bridge` & 6 OS/Arch Native Packages)**: Automated scoped npm publishing to `https://npm.pkg.github.com` (visible at `https://github.com/orgs/Synlexa/packages`) alongside optional `registry.npmjs.org` support via `NPM_TOKEN` in `.github/workflows/release.yml`.
- **Cross-Platform Desktop & Launcher Icons on Install**: Added `packaging/npm/synlexa-studio/scripts/desktop-shortcut.mjs`, `postinstall.mjs` desktop shortcut creation, and `synlexa-studio install-desktop` / `uninstall-desktop` CLI commands, plus Desktop & Start Menu / `.desktop` shortcut creation in `packaging/install.sh` (macOS + Linux) and `packaging/install.ps1` (Windows).
- **CLI Icon & macOS LaunchServices Resilience**: Added `SYNLEXA_ICON_PATH` lookup and `-psn_*` argument filtering in `apps/desktop/native/src/main.rs` and `bin/synlexa-studio.mjs`, plus `EADDRINUSE` port fallback in the Node HTTP launcher.

## [0.4.1] - 2026-11-16

### Added
- **Shared 3D Workspace Bridge (`Studio3DBridge` & `Project3DContextBanner`)**: Synchronized 3D focus, residue/pocket highlighting, docking box state, and active project assets across Chemistry, Peptide, CRISPR, Ramachandran, Sequence Deviation, Results, Workflow Canvas, Compute Nodes, Plugins, and Library workbenches (`WorkbenchShared.tsx`, `studioBridge.ts`).
- **2D Sketcher & RDKit SMARTS Enhancements**: Added `carboxyl` and `amide` sketcher templates (`sketcherGraph.ts`) and full multi-match SMARTS atom/bond highlighting (`rdkitCore.ts`, `rdkitAndSketcher.test.ts`).
- **Split Pane & Side-by-Side Controls**: Added `merge_split` layout action and pane merge button (`workspaceLayout.ts`, `EditorArea.tsx`), plus direct side-by-side split buttons in `ToolsPanel` (`Shell.tsx`).

### Changed
- **Workbench UI Polish**: Replaced decorative star icons with domain icons (`FlaskConical`, `Brain`) across `WorkbenchShared`, `SequenceDeviationTrack`, `RamachandranPanel`, `ThinkingProcessPanel`, and `ChemistryWorkbench`.

## [0.4.0] - 2026-11-16

### Added
- **Apache License 2.0 Open-Source Release** under https://github.com/Synlexa/synlexa-studio (`LICENSE`, `NOTICE`, `TRADEMARKS.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `GOVERNANCE.md`, `CITATION.cff`, `ROADMAP.md`, `.zenodo.json`).
- **Python SDK (`bindings/python`, `synlexa-studio-sdk`)** providing typed access to local `studio-cli` deterministic kernels (`compare_structures`, `inspect_structure`, `analyze_peptide`, `analyze_gene`, `analyze_smiles`, `analyze_ramachandran`) and remote/local `synlexa-compute` GPU jobs.
- **Developer Documentation & Reproducible Examples**: Added `docs/installation.md`, `docs/sdk-and-mcp.md`, `docs/scientific-methods.md`, `docs/cloud-integration.md`, `docs/contributing-and-sync.md`, and runnable examples under `examples/`.
- **Build & Version Automation**: Added `scripts/prepare-wasm.mjs` (removes 7.5 MiB of prebuilt `.wasm` blobs from git and builds/copies from source on demand), `scripts/check-version-sync.mjs`, and `scripts/bump-version.mjs` to enforce unified versioning across Rust, Tauri, npm, Python, installers, and Homebrew.
- **Unified CI Pipeline (`.github/workflows/ci.yml`)**: Automated Rust, C++20 CTest, WebAssembly, TypeScript/Vitest, Python SDK + compute-worker tests, Native-vs-Wasm parity benchmarks, Gitleaks secret scan, license audit, and doc checks.
- **Rich Markdown & Thinking Trace UI**: Structured `MarkdownContent` and `ThinkingProcessPanel` components across `AssistantView` and `GeminiAgentPanel` (`markdownAndThinking.test.ts`).

### Changed
- **Dynamic Version Injection**: Replaced hardcoded version strings in `studio-cli`, `synlexa-studio-desktop-native`, Vite Web IDE (`SettingsView`, `mcpServer`), and `synlexa-studio` npm launcher with build-time/manifest values.
- **Configurable Optional Cloud Endpoints**: Parameterized `VITE_SYNLEXA_CLOUD_URL` in `apps/web/src/lib/studioAuth.ts` (defaults to `https://synlexa.com`).
- **Packaging & Tap Alignment**: Updated `install.sh`, `install.ps1`, Homebrew Formula & Cask (`postflight_steps`, removed deprecated `verified:`), and `release.yml` for GitHub Releases under `Synlexa/synlexa-studio` alongside CDN mirror fallback.

## [0.3.0] - 2026-11-16

### Added
- Multi-project workspace store (`projectsStore.ts`), live agent thinking trace UI, and per-category tool permission gates (`toolPermissions.ts`).
- Interactive Tutorial Guide modal (`TutorialGuideModal.tsx`).
- Colab/GPU external compute bridge (`synlexa-compute` + `synlexa_colab_gpu.ipynb`), Mol\* Pro 3D viewer, RDKit WASM 2D sketcher & PAINS/Brenk alerts, workflow DAG canvas, and plugin registry.

## [0.2.0] - 2026-11-16

### Added
- Native macOS AppKit / WKWebView window launcher (`apps/desktop/native/src/macos_window.m`).
- Multi-OS release packaging (`macOS` Universal `.dmg`/`.tar.gz`, `Linux` `.AppImage`/`.deb`/`.tar.gz`, `Windows` x64/arm64 `.zip`, npm tarballs, `install.sh`, `install.ps1`, Homebrew Formula/Cask).

## [0.1.0] - 2026-11-15

### Added
- Initial pure-Rust deterministic core (`synlexa-bio-core`), C++20 reference implementation (`core/`), `studio-cli`, `studio-wasm` ABI v1, `@synlexa/wasm-bridge`, and offline Web IDE (`@synlexa/studio-web`) with pinned RCSB/AlphaFold DB/PubChem benchmarks.
