# Contributing to Fablarr

For a security concern, use [private reporting](SECURITY.md#report-a-problem). For other bugs, include the steps, expected result, actual result and client version. Use invented paths and remove passwords, keys, setup codes, personal names and tracker links.

## Run the checks

Use Node 24 or newer. From the project root run `npm test`. The tests use temporary folders and pretend services. No package install is needed. For a focused run, try `node --test test/clients.test.ts`. The [test workflow](.github/workflows/test.yml) also checks types and builds the container.

Use [test/fakes.ts](test/fakes.ts) for client responses. Keep tests offline and use made-up credentials. Never connect tests to a real library or tracker. The interactive demo can contact online book catalogues.

## Before submitting a change

- Keep runtime code dependency-free. The [code map](docs/how-it-works.md#the-code) shows where each part lives.
- Add a regression test for a fix. For client work, check locked behaviour, credential handling and failure messages. Keep searches limited to selected indexers.
- Keep hard links and original names as defaults. Never overwrite a book. Only remove original files under explicit Usenet Move or verified cleanup settings. Test failure and recovery with fakes.
- For page changes, use the `h()` helper, check keyboard navigation, narrow screens and both colour schemes, and keep unchanged polls small.
- Describe what changed and which checks you ran. Update the relevant guide and the unreleased changes for user-facing work.
