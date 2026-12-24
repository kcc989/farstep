# Changelog

One small file for each change that a person who uses Farstep notices. The web app and the Mac app
show them in **Settings > General > Updates**.

The name is the day and a few words: `2026-12-24-plugins-in-sidebar.md`. The first line has the kind
and the change. A sentence or two can follow:

```md
Better: Plugins are in the main sidebar

They are under Projects. Before, they were in the account menu.
```

- `New`: something that was not possible before. `Better`: something works better. `Fixed`: something
  did not work.
- Say what the person can do or see now, in simple words. Do not say how it was made: no names of
  files, code, pull requests or tools that only a developer of Farstep knows.
- One entry for one change, also when it took several pull requests. Then correct the entry that is
  there.
- Say so if it is only in the web app or only in the Mac app.
- Only say what is true and was checked.

**No entry** for a change that nobody notices: a refactor, a test, CI, or the docs. Then write the line
`Changelog: none` in a commit message. CI asks for one of the two when a pull request changes the apps,
the server or the installer (`scripts/changelog-check.ts`).

One file for each change, so that two pull requests never conflict here. The apps read the files of a
new version from GitHub (`packages/server/src/lib/Changelog.ts`).
