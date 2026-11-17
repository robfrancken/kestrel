---
layout: home
title: '{brand}'
titleTemplate: Free, open-source developer tools

hero:
  name: '{brand}'
  text: Free, open-source developer tools
  tagline: One desktop app for macOS, Windows and Linux, made of applets that share your Projects, servers and safety rules. Every feature is free, forever.
  actions:
    - theme: brand
      text: Install
      link: /install
    - theme: alt
      text: Get started
      link: /getting-started
    - theme: alt
      text: View on GitHub
      link: https://github.com/robfrancken/kestrel
---

<div class="vp-doc home-content">

## The applets

{brand} is one window with an applet for each job. Each applet has its own guide; what they share, such as [Home](./guide/home.md), [Projects and environments](./guide/projects.md), [the safety ladder](./guide/safety.md) and [settings](./guide/settings.md), has one guide for all of them.

<AppletCards />

## What every applet shares

- **Every feature is free.** MIT licensed. No paid tier, no trial, no feature held back. No accounts and no telemetry.
- **Safe with production.** Tag an environment as production and {brand} asks before anything that changes it, in every applet. See [the safety ladder](./guide/safety.md).
- **Projects.** Open a codebase's folder as a Project and its databases, servers and environments sit together, with the active environment always in the title bar. See [Projects and environments](./guide/projects.md).
- **SSH built in.** Reach databases and servers behind one or more bastions with keys, agents and known-hosts checks.
- **Equal on every OS.** The same app on macOS, Windows and Linux, with each platform's own shortcuts. See [Keyboard shortcuts](./shortcuts.md).

</div>

<style scoped>
.home-content {
  max-width: 1152px;
  margin: 48px auto 0;
  padding: 0 24px;
}
</style>
