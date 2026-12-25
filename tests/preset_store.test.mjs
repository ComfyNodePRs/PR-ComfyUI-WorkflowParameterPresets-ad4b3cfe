import test from "node:test";
import assert from "node:assert/strict";

import {
	apply_preset,
	capture_preset,
	create_preset,
	create_preset_state,
	duplicate_preset,
	get_targetable_controls,
	get_targetable_widgets,
	normalize_preset_state,
	remove_targets_from_node,
	add_targets_to_preset,
	repair_target,
	resolve_preset,
	save_targets_to_preset,
	set_target_value,
	validate_widget_value,
} from "../web/preset_store.js";

function create_graph(id = undefined)
{
	return {
		id,
		nodes: [],
		getNodeById(node_id)
		{
			return this.nodes.find((node) => String(node.id) === String(node_id)) ?? null;
		},
	};
}

function add_node(graph, node)
{
	node.graph = graph;
	graph.nodes.push(node);
	return node;
}

function create_fixture()
{
	const root = create_graph("root-instance");
	const definition = create_graph("definition-a");
	root.subgraphs = new Map([[definition.id, definition]]);

	const root_node = add_node(root, {
		id: 10,
		title: "Sampler",
		type: "SamplerNode",
		widgets: [
			{ name: "steps", label: "Steps", type: "number", value: 8 },
			{ name: "button", type: "button", value: null },
		],
	});
	const subgraph_node = add_node(definition, {
		id: 20,
		title: "Postprocess Task",
		type: "EnumCombo",
		widgets: [
			{ name: "choice", label: "Task", type: "combo", value: "POST_TASK" },
		],
	});
	return { root, root_node, subgraph_node };
}

test("normalizes persisted state without trusting malformed entries", () =>
{
	const state = normalize_preset_state({
		version: 1,
		selected_preset_id: "missing",
		presets: [
			{
				id: "portrait",
				name: "Portrait",
				targets: [
					{
						id: "target-a",
						graph_id: null,
						node_id: 10,
						widget_name: "steps",
						widget_type: "number",
						widget_index: 0,
						value: 8,
					},
					{ id: "broken-target" },
				],
			},
			{ id: "portrait", name: "Duplicate ID" },
		],
	});

	assert.equal(state.presets.length, 1);
	assert.equal(state.presets[0].targets.length, 1);
	assert.equal(state.selected_preset_id, "portrait");
});

test("captures root and subgraph widgets and applies their stored values", () =>
{
	const { root, root_node, subgraph_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	const root_widgets = get_targetable_widgets(root_node);
	const subgraph_widgets = get_targetable_widgets(subgraph_node);

	add_targets_to_preset(state, preset.id, root_node, [root_widgets[0]], root);
	add_targets_to_preset(state, preset.id, subgraph_node, [subgraph_widgets[0]], root);
	assert.equal(preset.targets.length, 2);
	assert.equal(preset.targets[0].graph_id, null);
	assert.equal(preset.targets[1].graph_id, "definition-a");

	root_node.widgets[0].value = 20;
	subgraph_node.widgets[0].value = "INPAINT";
	capture_preset(root, preset);
	assert.equal(preset.targets[0].value, 20);
	assert.equal(preset.targets[1].value, "INPAINT");

	const applied = [];
	const result = apply_preset(root, preset, (widget, value) =>
	{
		widget.value = value;
		applied.push(value);
	});

	assert.equal(result.applied, 2);
	assert.equal(result.missing.length, 0);
	assert.deepEqual(applied, [20, "INPAINT"]);
});

test("reports missing references instead of applying them elsewhere", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	const widgets = get_targetable_widgets(root_node);
	add_targets_to_preset(state, preset.id, root_node, [widgets[0]], root);

	root_node.id = 99;
	const resolution = resolve_preset(root, preset);
	assert.equal(resolution.resolved.length, 0);
	assert.equal(resolution.missing.length, 1);
	assert.equal(resolution.missing[0].status, "missing_node");
});

test("repairing a missing target retains the stored value", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	const widgets = get_targetable_widgets(root_node);
	add_targets_to_preset(state, preset.id, root_node, [widgets[0]], root);
	const target = preset.targets[0];
	target.value = 31;

	const replacement = add_node(root, {
		id: 77,
		title: "Replacement",
		type: "SamplerNode",
		widgets: [{ name: "steps", label: "Steps", type: "number", value: 4 }],
	});
	repair_target(state, preset.id, target.id, replacement, get_targetable_widgets(replacement)[0], root);

	const resolution = resolve_preset(root, preset);
	assert.equal(resolution.missing.length, 0);
	assert.equal(resolution.resolved[0].widget, replacement.widgets[0]);
	assert.equal(target.value, 31);
});

test("repairing onto an existing target keeps the repaired value without duplicating it", () =>
{
	const { root } = create_fixture();
	const node = add_node(root, {
		id: 65,
		title: "Int",
		type: "Int",
		widgets: [{ name: "value", type: "number", value: 8 }],
	});
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	const widget = get_targetable_widgets(node)[0];
	add_targets_to_preset(state, preset.id, node, [widget], root);
	preset.targets[0].value = 5;
	preset.targets.push({
		id: "missing-target",
		kind: "widget",
		graph_id: null,
		node_id: 999,
		node_label: "Deleted",
		widget_name: "value",
		widget_label: "value",
		widget_type: "number",
		widget_index: 0,
		widget_use_index: false,
		value: 12,
	});

	assert.equal(repair_target(state, preset.id, "missing-target", node, widget, root), true);
	assert.equal(preset.targets.length, 1);
	assert.equal(preset.targets[0].id, "missing-target");
	assert.equal(preset.targets[0].value, 12);
	assert.equal(resolve_preset(root, preset).resolved.length, 1);
});

test("duplicate preset targets receive distinct ids and names stay unique", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	add_targets_to_preset(state, preset.id, root_node, [get_targetable_widgets(root_node)[0]], root);
	const copy = duplicate_preset(state, preset.id);

	assert.equal(copy.name, "Portrait copy");
	assert.notEqual(copy.targets[0].id, preset.targets[0].id);
	assert.equal(remove_targets_from_node(
		state,
		copy.id,
		root_node,
		get_targetable_widgets(root_node),
		root,
	), 1);
	assert.equal(copy.targets.length, 0);
});

test("widgets that reuse a name remain distinct by their original index", () =>
{
	const { root } = create_fixture();
	const node = add_node(root, {
		id: 55,
		title: "Repeated names",
		type: "RepeatedNode",
		widgets: [
			{ name: "value", label: "First", type: "string", value: "a" },
			{ name: "value", label: "Second", type: "string", value: "b" },
		],
	});
	const widgets = get_targetable_widgets(node);
	const state = create_preset_state();
	const preset = create_preset(state, "Repeated");

	add_targets_to_preset(state, preset.id, node, [widgets[1]], root);
	add_targets_to_preset(state, preset.id, node, [widgets[0]], root);
	assert.equal(preset.targets.length, 2);
	assert.equal(preset.targets[0].widget_index, 1);
	assert.equal(preset.targets[1].widget_index, 0);
	assert.equal(resolve_preset(root, preset).resolved.length, 2);
});

test("control widgets that use framework serialization remain targetable", () =>
{
	const { root } = create_fixture();
	const node = add_node(root, {
		id: 60,
		title: "Seed",
		type: "PrimitiveInt",
		widgets: [
			{ name: "value", type: "number", value: 42 },
			{
				name: "control_after_generate",
				label: "control after generate",
				type: "combo",
				value: "fixed",
				options: { values: ["fixed", "increment"], serialize: false },
			},
		],
	});
	const widgets = get_targetable_widgets(node);

	assert.deepEqual(widgets.map((entry) => entry.name), ["value", "control_after_generate"]);
});

test("saving an existing widget selection recaptures its current value", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	const widgets = get_targetable_widgets(root_node);
	add_targets_to_preset(state, preset.id, root_node, [widgets[0]], root);
	assert.equal(preset.targets[0].value, 8);

	root_node.widgets[0].value = 24;
	const result = save_targets_to_preset(state, preset.id, root_node, [widgets[0]], root);

	assert.deepEqual(result, { added: 0, recaptured: 1 });
	assert.equal(preset.targets[0].value, 24);
});

test("nodes without serializable widgets can still target bypass state", () =>
{
	const { root } = create_fixture();
	const node = add_node(root, {
		id: 70,
		title: "Empty node",
		type: "EmptyNode",
		mode: 0,
		widgets: [],
	});
	const controls = get_targetable_controls(node);
	assert.equal(controls.length, 1);
	assert.equal(controls[0].kind, "node_mode");
	assert.equal(controls[0].value, false);

	const state = create_preset_state();
	const preset = create_preset(state, "Bypass");
	save_targets_to_preset(state, preset.id, node, controls, root);
	node.mode = 0;

	let applied_mode = null;
	apply_preset(root, preset, () => {}, (target_node, bypassed) =>
	{
		applied_mode = bypassed ? 4 : 0;
		target_node.mode = applied_mode;
	});
	assert.equal(applied_mode, 0);

	node.mode = 4;
	capture_preset(root, preset);
	node.mode = 0;
	apply_preset(root, preset, () => {}, (target_node, bypassed) =>
	{
		target_node.mode = bypassed ? 4 : 0;
	});
	assert.equal(node.mode, 4);
});

test("stored values can be edited and are validated against the widget", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	add_targets_to_preset(state, preset.id, root_node, [get_targetable_widgets(root_node)[0]], root);
	const target = preset.targets[0];

	assert.equal(set_target_value(state, preset.id, target.id, 7), true);
	assert.equal(target.value, 7);
	assert.equal(validate_widget_value(7, root_node.widgets[0]).ok, true);
	assert.equal(validate_widget_value("seven", root_node.widgets[0]).ok, false);
});

test("invalid stored values are skipped instead of applied", () =>
{
	const { root, root_node } = create_fixture();
	const state = create_preset_state();
	const preset = create_preset(state, "Portrait");
	add_targets_to_preset(state, preset.id, root_node, [get_targetable_widgets(root_node)[0]], root);
	preset.targets[0].value = "not a number";

	const resolution = resolve_preset(root, preset);
	assert.equal(resolution.resolved.length, 0);
	assert.equal(resolution.missing.length, 1);
	assert.equal(resolution.missing[0].status, "invalid_value");
});
