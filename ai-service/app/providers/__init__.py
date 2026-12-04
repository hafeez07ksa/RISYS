from . import groq

# Keyed by the contract's `provider` value; the gateway decides which one is allowed.
PROVIDERS = {"groq": groq.complete}
