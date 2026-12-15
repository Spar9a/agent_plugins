---
name: save
description: Save to the Avanzel library what this project's recent sessions missed, by delegating to the `library-updater` subagent.
disable-model-invocation: true
---

# Save to Avanzel

1. Spawn the `avanzel:library-updater` subagent with the Agent tool. Pass the project folder; with no transcript list it reads the project's 5 newest sessions.
2. Return its result. Do no mining or saving yourself.
