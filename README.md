<img src="./browser/icon.png" width="50" align="left" alt="Testcord">Testcord

[![Release](https://img.shields.io/gitlab/v/release/testcord-devs%2Ftestcord?gitlab_url=https%3A%2F%2Fgit.testcord.dev&label=Latest+Release&color=blue)](https://git.testcord.dev/testcord-devs/testcord/-/releases)
[![Discord](https://img.shields.io/discord/1434211283317690502?color=5865F2&label=Discord&logo=discord&logoColor=white)](https://discord.gg/EMDpkV57gW)
[![Owner](https://img.shields.io/badge/Owner-x2b1-red?logo=codeberg&logoColor=white)](https://codeberg.org/x2b1)
[![CO-Owner](https://img.shields.io/badge/Owner-dxrx99-orange?logo=codeberg&logoColor=white)](https://codeberg.org/dxrx99)

Testcord is a fork of [Equicord](https://github.com/Equicord/Equicord) which is a fork of [Vencord](https://github.com/Vendicated/Vencord), with over 750 plugins.

You can join our [Discord server](https://discord.gg/UjAbZCgXtB) for commits, changes, chatting, or even support.

## What makes Testcord different?

- **750+ plugins**, more than any other fork
- **No rules** on which plugins can be added
- You decide what plugins you wanna use, not some admin that might not be comfortable with it (indi reference)
- Less stable, more fun

## Included Plugins

Testcord's included plugins can be found [here](https://Testcord.dev).

## Installing / Uninstalling

**Windows**

- [CLI](https://git.testcord.dev/testcord-devs/testcord/-/releases)
- [GUI](https://git.testcord.dev/testcord-devs/testcord/-/releases)

**MacOS**

- [GoofCord Guide](GoofCordGuide.md)

**Linux**

- [CLI x11 & Wayland](https://git.testcord.dev/testcord-devs/testcord/-/releases)
- [GUI x11 & Wayland](https://git.testcord.dev/testcord-devs/testcord/-/releases)
- [Wayland only](https://git.testcord.dev/testcord-devs/testcord/-/releases)
- [x11 only](https://git.testcord.dev/testcord-devs/testcord/-/releases)

## Installing Testcord Devbuild — recommended

shell:

```sh
bash -c "$(curl -fsSL https://git.testcord.dev/testcord-devs/testcord/-/raw/main/misc/install.sh)"
```

### Dependencies

[Git](https://git-scm.com/) and [Node.JS LTS](https://nodejs.org/) are required.

Install `pnpm`:

> ❗ This next command may need to be run as admin/root depending on your system, and you may need to close and reopen your terminal for pnpm to be in your PATH.

```sh
npm i -g pnpm
```

> ❗ **IMPORTANT** — Make sure you aren't using an admin/root terminal from here onwards. It will mess up your Discord/Testcord instance, and you will most likely have to reinstall.

Clone Testcord:

```sh
git clone https://git.testcord.dev/testcord-devs/testcord
cd testcord
```

Install dependencies:

```sh
pnpm install --frozen-lockfile
```

Build Testcord:

```sh
pnpm build
```

You can also build dev (additional plugins) (not required):

```sh
pnpm dev
```

Inject Testcord into your desktop client:

```sh
pnpm inject
```

Build Testcord for web:

```sh
pnpm buildWeb
```

After building Testcord's web extension, locate the appropriate ZIP file in the `dist` directory and follow your browser's guide for installing custom extensions, if supported.

> Note: Firefox extension zip requires Firefox for Developers

## Credits

- [Thororen](https://github.com/thororen1234) for creating [Equicord](https://github.com/Equicord/Equicord)
- [Vendicated](https://github.com/Vendicated) for creating [Vencord](https://github.com/Vendicated/Vencord)
- [verticalsync](https://github.com/verticalsync) for [Suncord](https://github.com/verticalsync/Suncord)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Testcord/TestCord&type=Date)](https://www.star-history.com/#Testcord/TestCord&type=date&legend=bottom-right)

## Disclaimer

Discord is a trademark of Discord Inc., and solely mentioned for the sake of descriptivity. Mentioning it does not imply any affiliation with or endorsement by Discord Inc. Testcord is not affiliated with Equicord or Vencord.

<details>
<summary>⚠️ Using Testcord, Equicord or Vencord violates Discord's Terms of Service</summary>
    <br>
    <p>Any Discord custom client is against TOS. Though we haven't seen anyone get banned for it yet. Unless you abuse (and by that I mean really abuse) risky plugins like statusRotation/sendtoalldms, etc. If you use these risky plugins with care, you'll be okay.</p>
</details>
