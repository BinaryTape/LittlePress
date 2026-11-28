# Widget authoring examples

Use the [Widget integration guide](../../../../playground/web/content/docs/en/widget/index.mdx)
for requests, display, actions, and refresh behavior. The compiler tests use
the following two examples.

## Widget LPML example

```xml
<ui-surface state="success">
  <ui-column gap="md">
    <ui-row align="center" justify="between" wrap="true" gap="sm">
      <ui-title value="{$/summary/title}" />
      <ui-chip label="{$/summary/status}" tone="positive" />
    </ui-row>
    <ui-result-list source="{$/items}" />
    <ui-divider />
    <ui-row justify="end" wrap="true">
      <ui-button label="Refresh" action="results.refresh" />
    </ui-row>
  </ui-column>
</ui-surface>
```

The compiler checks tag names, props, slots, layout structure, data paths,
repeats, conditions, calculations, and action payloads. It enforces node,
text, and byte limits and keeps governance metadata out of renderer messages.
If the model output is invalid, repair takes place before compilation.
Refresh rejects an invalid plan.

## Action declaration example

Declare each action and its payload bindings. The Host validates again before
running it.

```json
{
  "name": "order.confirm_payment",
  "label": "Confirm payment",
  "handler": "host",
  "payload_schema": {
    "type": "object",
    "properties": {
      "order_id": {"type": "string"}
    },
    "required": ["order_id"],
    "additionalProperties": false
  },
  "payload_bindings": {
    "order_id": {"source": "data", "path": "/order/id"}
  },
  "loading_behavior": "container",
  "risk": "high",
  "invokes_model": false
}
```
