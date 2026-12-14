# <img src="./browser/icon.png" width="50" align="left" alt="Testcord"> Testcord

[![Release](https://img.shields.io/gitlab/v/release/testcord-devs%2Ftestcord?gitlab_url=https%3A%2F%2Fgit.testcord.dev&label=Latest+Release&color=blue)](https://git.testcord.dev/testcord-devs/testcord/-/releases)
[![Discord](https://img.shields.io/discord/1434211283317690502?color=5865F2&label=Discord&logo=discord&logoColor=white)](https://discord.gg/EMDpkV57gW)
[![Owner](https://img.shields.io/badge/Owner-x2b1-red?logo=codeberg&logoColor=white)](https://codeberg.org/x2b1)
[![CO-Owner](https://img.shields.io/badge/Owner-dxrx99-orange?logo=codeberg&logoColor=white)](https://codeberg.org/dxrx99)

Testcord is a fork of [Equicord](https://github.com/Equicord/Equicord), which is a fork of [Vencord](https://github.com/Vendicated/Vencord).

Join our [Discord server](https://discord.gg/UjAbZCgXtB) for updates, discussion and support.

## What makes Testcord different?

- [750+ plugins](https://testcord.dev), more than any other fork
- **No rules** on which plugins can be added
- You decide what plugins you wanna use, not some admin that might not be comfortable with it (indi reference)
- Less stable, more fun

Testcord also supports custom CSS, themes, optional settings sync and browser use through an extension or userscript.

## Installing / Uninstalling

- **Windows and Linux:** Download the GUI or CLI from the [Testcord installer releases](https://git.testcord.dev/testcord-devs/testcordinstaller/-/releases/latest). Linux builds support X11 and Wayland.
- **macOS:** See the [GoofCord Guide](GoofCordGuide.md).

## Installing Testcord Devbuild — recommended

[Shell installer](https://git.testcord.dev/testcord-devs/testcord/-/raw/main/misc/install.sh)

<details>
<summary>Build Testcord from source</summary>

Requires [Git](https://git-scm.com/), [Node.js LTS](https://nodejs.org/) and pnpm. Install pnpm with `npm i -g pnpm` if needed, then reopen your terminal if `pnpm` is not on your PATH.

> [!WARNING]
> Run the commands below as a regular user. An administrator or root shell can leave Discord and Testcord files inaccessible to your account.

```sh
git clone https://git.testcord.dev/testcord-devs/testcord.git
cd testcord
pnpm install --frozen-lockfile
pnpm build --dev
pnpm inject
```

Use `pnpm dev` to rebuild automatically while editing.

For the web extension, run `pnpm buildWeb`, then install the ZIP from `dist` using your browser's guide for custom extensions. The Firefox ZIP requires Firefox Developer Edition.

</details>

## Credits

- [Equicord](https://github.com/Equicord/Equicord) by [Thororen](https://github.com/thororen1234)
- [Vencord](https://github.com/Vendicated/Vencord) by [Vendicated](https://github.com/Vendicated)
- [Suncord](https://github.com/verticalsync/Suncord) by [verticalsync](https://github.com/verticalsync), now merged into Equicord

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Testcord/TestCord&type=Date)](https://www.star-history.com/#Testcord/TestCord&type=date&legend=bottom-right)

## Disclaimer

Discord is a trademark of Discord Inc. and is mentioned solely for descriptive purposes. Testcord is not affiliated with or endorsed by Discord Inc., Equicord or Vencord.

<details>
<summary>⚠️ Using Testcord, Equicord or Vencord violates Discord's Terms of Service</summary>

Using a modified client can put your account at risk. If losing access to your account would be unacceptable, use the official client without modifications.

</details>
