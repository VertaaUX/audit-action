# How `dist/` is built

GitHub runs the committed bundle in `dist/`, not the source.

`dist/` in this release is copied byte for byte from the reviewed build in the
private VertaaUX repository, where the Action is developed. The files in `src/`
and `lib/` are the source of that build. Three things differ, so that this
repository builds on its own:

- `lib/` holds the four shared files that the Action needs. In the private
  repository they are one level higher, so imports read `../lib/` here and
  `../../lib/` there.
- One internal type in `lib/audit-engine/scan-manifest.ts` is `unknown` here. It
  has no effect on the compiled code.
- `lib/package.json` marks those files as CommonJS, as they are compiled there.

To build it yourself with Node.js 24.24.0 or a newer 24.x:

```bash
npm ci
npx ncc build src/index.ts -o /tmp/dist --source-map --license licenses.txt
diff /tmp/dist/index.js dist/index.js
```

Expect 18 changed lines in `index.js`: the internal numbers that the bundler
gives the four shared modules, and one comment with their path. The code is the
same. The source map differs in those paths and in the edits above, and
`licenses.txt` in `dist/` lists the private repository's own MIT license once
more.
