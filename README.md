# ComfyUI Workflow Parameter Presets

https://github.com/user-attachments/assets/c71b6055-991a-4e31-b0b7-66cbc2800d88

This extension adds a frontend-only **Workflow Presets** node for saving
selected widget values in a workflow.

## Use

1. Add a **Workflow Presets** node from the `Sparknight` node category.
2. Create a preset in the node. Enable **Capture entire workflow** while creating
   it to include every supported input and bypass state in the workflow and its
   subgraphs.
3. Select the preset on the controller node, then right-click a node, subgraph
   header, or individual input and choose **Workflow Presets**. The editor uses
   the current preset by default.
   Selecting multiple nodes first opens the editor for all selected nodes,
   grouped by node.
4. Use the **Presets** tab in the editor only when the same selection should be
   applied to other presets or to presets owned by another controller node.
5. Use **Apply** on the controller node to set the stored values. Open
   **Edit** to edit stored values inline or use **Recapture all** to refresh them
   from the current graph. Saving checked widgets in the editor also recaptures
   their values.

Inline choice values use a searchable, selection-constrained popup rather than a
free-form text field, so values such as `sampler_name` can be filtered without
entering an unsupported option.

**Edit** groups saved inputs by node. Each group's action button reopens the
widget chooser for that node; its trash button removes all group inputs.
Its collapsible **Batch Rules** section can match nodes by title across the
workflow using case-insensitive wildcards (`*` and `?`) or regular expressions.
An optional input-name pattern such as `width` restricts matches to those
inputs; leaving it empty includes every supported input and bypass state.
**Add matches** materializes them as ordinary preset targets, and saved rules
can be reapplied after renaming nodes. Removing a rule leaves its existing
targets in place.

Presets are stored in the controller node's properties, inside the workflow
JSON. Applying a preset changes the live graph and does not add an execution
node or automatically reapply values when the workflow is queued.

References use the owning graph, node ID, and widget name. Moving a node or
renaming a subgraph does not invalidate a target. If a node or widget is
removed, its target is reported as missing in **Edit** and can be manually
rebound without losing the stored value.

Every node also exposes a **Node mode** target, including nodes that have no
serializable widgets. Its stored value controls whether applying the preset
keeps the node active or bypassed.

## Development

Run the model tests with:

```sh
node --test tests/*.test.mjs
```
