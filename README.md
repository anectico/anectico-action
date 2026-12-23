# Anectico GitHub Action

Comments on a pull request with the people its changes reach, uploads source maps and registers the
release. It runs the Anectico CLI in your workflow. It runs no model and sends no source code.

```yaml
name: Anectico
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  reach:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: anectico/anectico-action@v1
        with:
          api-key: ${{ secrets.ANECTICO_PR_KEY }}
          project: <project-id>
          environment: production
```

Give pull requests a key that can only read, and releases a separate key. The action reads nothing
on a pull request from a fork, does nothing on `pull_request_target`, writes only counts into the
comment, leaves those out in a public repository unless you set `public-counts: true`, and passes
when Anectico cannot be reached.

Keys, the change map, releases, monorepos and every input:
[Show who a pull request reaches](https://anectico.com/docs/investigate/change-exposure-in-pull-requests).
