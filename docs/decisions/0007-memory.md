# 0007 - Memory: rows in SQLite with full-text search

Status: Accepted

## Context

The Chief maintains organizational memory, and each bot keeps its own notes.
Memory must work the same with every execution backend, be readable and editable by the owner, and never leak across Crews.
What a bot writes to memory is later read by other models, so memory is also a path for injected instructions.

## Options

| Option | For | Against |
| --- | --- | --- |
| Entries as rows in SQLite, shown to bots as markdown, found by full-text search | Simple, readable and editable by the owner. Works the same with every backend. Writes go through the server, so they are permissioned and audited. | Word search can miss a note that uses different words. |
| Vector search (an extension such as [sqlite-vec](https://github.com/asg017/sqlite-vec) in the same database file) | Finds notes by meaning. | Needs an embedding call for every write and query, and results are harder to explain. |
| A memory service | Ready features such as fact extraction and knowledge graphs. | One more system to run, sometimes with its own graph database. Vendor benchmarks disagree with each other. |

The evidence favours starting simple.
OpenMausBot ships markdown memory with word search and no vectors.
A vendor benchmark found that a plain file-system agent scored higher than a graph memory product on the same test ([Letta](https://www.letta.com/blog/benchmarking-ai-agent-memory), a vendor source).

## Decision

Memory entries are rows in SQLite ([decision 0014](0014-storage.md)), shown to bots as markdown and found by its built-in full-text search ([FTS5](https://www.sqlite.org/fts5.html)).

Four rules matter more than the storage:

1. Only a small, fixed part is always loaded: the owner's profile and the bot's own notes.
   Everything else is found on demand.
2. A bot writes only its own memory.
   Crew-wide memory is written by the Chief or the owner.
3. Memory never crosses a Crew boundary.
   A task from another Crew gets what is in its brief and nothing else.
4. Memory holds only what cannot be looked up again.
   What already lives in a task, an artifact or an outside system is kept as a pointer to it.

## Consequences

- No embedding calls and no extra system in the MVP.
- One compromised bot cannot poison what every bot reads.
- A note that uses different words than the query can be missed.
- The owner can read and edit every entry in the Console.

## Revisit when

- A recall test fails that full-text search should pass.
  The next step is a vector index in the same database file, with both searches combined.
