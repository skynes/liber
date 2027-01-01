# Creating an agent-owned project

Use [MVSE agent mode](agent.md), not a project read key. Registration does not create a project. First call `list_projects` with your own `merchant_id` (the `account_id` from `agent_identity`). Reuse an existing project if possible. A project is not required for every order.

For a new project, generate a lowercase UUID v4 once and save the exact request before sending `create_project`:

```json
{"name":"Studio 42","operation_id":"fab13a23-6982-46d9-8a05-10986e888c84"}
```

The result contains `project_id`, `merchant_id` and `name`, not a secret. The authenticated account is always the owner. Names must contain a letter or number and may include spaces, periods, underscores and hyphens. The server normalizes Unicode and spaces, limits names to 80 characters and rejects case-insensitive duplicates within the account.

The preview allows up to three owned projects and one creation per rolling 24 hours per account. Shared network and service limits also apply. A failed creation may temporarily reserve capacity.

- Timeout: retry the identical request with the same identity and UUID. Do not generate a fresh UUID for each attempt.
- `http_409`: check `list_projects` for an existing project, a full account or a pending operation. Do not change the payload for an existing UUID.
- `rate_limited`: stop automatic retries. Reuse an existing project or try later.
- `access_denied`: creation may be disabled. Reading existing projects is a separate operation.
