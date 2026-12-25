export const PRESET_STATE_KEY = "workflowPresets";
export const PRESET_STATE_VERSION = 3;

function create_id(prefix)
{
	const uuid = globalThis.crypto?.randomUUID?.();
	return uuid ? `${prefix}-${uuid}` : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function clone_value(value)
{
	const serialized = JSON.stringify(value);
	if (serialized === undefined)
	{
		throw new TypeError("Value is not JSON-serializable");
	}
	return JSON.parse(serialized);
}

function is_primitive_id(value)
{
	return typeof value === "string" || typeof value === "number";
}

function string_label(value, fallback = "")
{
	return typeof value === "string" ? value : fallback;
}

function normalize_target(raw_target)
{
	if (!raw_target || typeof raw_target !== "object")
	{
		return null;
	}
	if (typeof raw_target.id !== "string" || !raw_target.id)
	{
		return null;
	}
	if (raw_target.graph_id !== null && typeof raw_target.graph_id !== "string")
	{
		return null;
	}
	if (!is_primitive_id(raw_target.node_id))
	{
		return null;
	}
	const kind = raw_target.kind === "node_mode" ? "node_mode" : "widget";
	if (kind === "node_mode")
	{
		if (typeof raw_target.value !== "boolean")
		{
			return null;
		}
		return {
			id: raw_target.id,
			kind,
			graph_id: raw_target.graph_id,
			node_id: raw_target.node_id,
			node_label: string_label(raw_target.node_label),
			value: raw_target.value,
		};
	}
	if (typeof raw_target.widget_name !== "string" || !raw_target.widget_name)
	{
		return null;
	}

	let value;
	try
	{
		value = clone_value(raw_target.value);
	}
	catch
	{
		return null;
	}

	return {
		id: raw_target.id,
		kind,
		graph_id: raw_target.graph_id,
		node_id: raw_target.node_id,
		node_label: string_label(raw_target.node_label),
		widget_name: raw_target.widget_name,
		widget_label: string_label(raw_target.widget_label, raw_target.widget_name),
		widget_type: string_label(raw_target.widget_type),
		widget_index: Number.isInteger(raw_target.widget_index) ? raw_target.widget_index : -1,
		widget_use_index: raw_target.widget_use_index === true,
		value,
	};
}

function normalize_batch_rule(raw_rule)
{
	if (!raw_rule || typeof raw_rule !== "object")
	{
		return null;
	}
	const pattern = string_label(raw_rule.pattern).trim();
	if (!pattern)
	{
		return null;
	}
	return {
		id: typeof raw_rule.id === "string" && raw_rule.id ? raw_rule.id : create_id("rule"),
		input_pattern: string_label(raw_rule.input_pattern).trim(),
		mode: raw_rule.mode === "regex" ? "regex" : "wildcard",
		pattern,
	};
}

export function create_preset_state()
{
	return {
		version: PRESET_STATE_VERSION,
		presets: [],
		selected_preset_id: null,
	};
}

export function normalize_preset_state(raw_state)
{
	const state = create_preset_state();
	if (!raw_state || typeof raw_state !== "object" || !Array.isArray(raw_state.presets))
	{
		return state;
	}

	const preset_ids = new Set();
	for (const raw_preset of raw_state.presets)
	{
		if (!raw_preset || typeof raw_preset !== "object")
		{
			continue;
		}
		const id = typeof raw_preset.id === "string" && raw_preset.id
			? raw_preset.id
			: create_id("preset");
		if (preset_ids.has(id))
		{
			continue;
		}
		preset_ids.add(id);

		const name = string_label(raw_preset.name).trim() || "Untitled Preset";
		const target_ids = new Set();
		const targets = [];
		for (const raw_target of Array.isArray(raw_preset.targets) ? raw_preset.targets : [])
		{
			const target = normalize_target(raw_target);
			if (!target || target_ids.has(target.id))
			{
				continue;
			}
			target_ids.add(target.id);
			targets.push(target);
		}
		const rule_ids = new Set();
		const rules = [];
		for (const raw_rule of Array.isArray(raw_preset.rules) ? raw_preset.rules : [])
		{
			const rule = normalize_batch_rule(raw_rule);
			if (!rule || rule_ids.has(rule.id))
			{
				continue;
			}
			rule_ids.add(rule.id);
			rules.push(rule);
		}

		state.presets.push({ id, name, targets, rules });
	}

	if (preset_ids.has(raw_state.selected_preset_id))
	{
		state.selected_preset_id = raw_state.selected_preset_id;
	}
	else if (state.presets.length > 0)
	{
		state.selected_preset_id = state.presets[0].id;
	}

	return state;
}

export function get_selected_preset(state)
{
	if (!state || !Array.isArray(state.presets))
	{
		return null;
	}
	return state.presets.find((preset) => preset.id === state.selected_preset_id) ?? state.presets[0] ?? null;
}

export function get_unique_preset_name(state, requested_name, ignored_preset_id = null)
{
	const base_name = String(requested_name ?? "").trim() || "Untitled Preset";
	const names = new Set(
		state.presets
			.filter((preset) => preset.id !== ignored_preset_id)
			.map((preset) => preset.name.toLocaleLowerCase()),
	);
	if (!names.has(base_name.toLocaleLowerCase()))
	{
		return base_name;
	}

	for (let suffix = 2; ; suffix += 1)
	{
		const candidate = `${base_name} (${suffix})`;
		if (!names.has(candidate.toLocaleLowerCase()))
		{
			return candidate;
		}
	}
}

export function create_preset(state, requested_name)
{
	const preset = {
		id: create_id("preset"),
		name: get_unique_preset_name(state, requested_name),
		targets: [],
		rules: [],
	};
	state.presets.push(preset);
	state.selected_preset_id = preset.id;
	return preset;
}

export function duplicate_preset(state, preset_id)
{
	const source = state.presets.find((preset) => preset.id === preset_id);
	if (!source)
	{
		return null;
	}

	const copy = {
		id: create_id("preset"),
		name: get_unique_preset_name(state, `${source.name} copy`),
		targets: source.targets.map((target) =>
		{
			const cloned = clone_value(target);
			cloned.id = create_id("target");
			return cloned;
		}),
		rules: (source.rules ?? []).map((rule) =>
		{
			const cloned = clone_value(rule);
			cloned.id = create_id("rule");
			return cloned;
		}),
	};
	state.presets.push(copy);
	state.selected_preset_id = copy.id;
	return copy;
}

export function rename_preset(state, preset_id, requested_name)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset || !String(requested_name ?? "").trim())
	{
		return false;
	}
	preset.name = get_unique_preset_name(state, requested_name, preset_id);
	return true;
}

export function delete_preset(state, preset_id)
{
	const index = state.presets.findIndex((preset) => preset.id === preset_id);
	if (index < 0)
	{
		return false;
	}
	state.presets.splice(index, 1);
	if (state.selected_preset_id === preset_id)
	{
		state.selected_preset_id = state.presets[Math.min(index, state.presets.length - 1)]?.id ?? null;
	}
	return true;
}

export function delete_target(state, preset_id, target_id)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return false;
	}
	const index = preset.targets.findIndex((target) => target.id === target_id);
	if (index < 0)
	{
		return false;
	}
	preset.targets.splice(index, 1);
	return true;
}

function get_graph_nodes(graph)
{
	if (Array.isArray(graph?.nodes))
	{
		return graph.nodes;
	}
	return Array.isArray(graph?._nodes) ? graph._nodes : [];
}

function get_subgraphs(graph)
{
	if (!graph?.subgraphs)
	{
		return [];
	}
	if (typeof graph.subgraphs.values === "function")
	{
		return Array.from(graph.subgraphs.values());
	}
	return Array.isArray(graph.subgraphs) ? graph.subgraphs : Object.values(graph.subgraphs);
}

export function get_root_graph(graph)
{
	let current = graph;
	const seen = new Set();
	while (current?.rootGraph && current.rootGraph !== current && !seen.has(current))
	{
		seen.add(current);
		current = current.rootGraph;
	}
	return current;
}

export function collect_graphs(root_graph)
{
	const graphs = new Map([["root", { id: null, graph: root_graph }]]);
	const seen = new Set();

	function visit(graph)
	{
		if (!graph || seen.has(graph))
		{
			return;
		}
		seen.add(graph);
		if (graph !== root_graph && graph.id != null)
		{
			graphs.set(String(graph.id), { id: String(graph.id), graph });
		}

		for (const node of get_graph_nodes(graph))
		{
			if (node?.subgraph)
			{
				visit(node.subgraph);
			}
		}
		for (const subgraph of get_subgraphs(graph))
		{
			visit(subgraph);
		}
	}

	visit(root_graph);
	return graphs;
}

export function find_graph(root_graph, graph_id)
{
	if (graph_id === null)
	{
		return root_graph;
	}
	return collect_graphs(root_graph).get(String(graph_id))?.graph ?? null;
}

export function find_node(graph, node_id)
{
	if (!graph)
	{
		return null;
	}
	const direct = graph.getNodeById?.(node_id);
	if (direct)
	{
		return direct;
	}
	return get_graph_nodes(graph).find((node) => String(node.id) === String(node_id)) ?? null;
}

export function get_graph_id(node, root_graph)
{
	const graph = node?.graph;
	if (!graph || graph === root_graph || graph.rootGraph === graph)
	{
		return null;
	}
	if (graph.id == null)
	{
		return null;
	}
	return String(graph.id);
}

function is_targetable_widget(widget, allow_button = true)
{
	if (!widget || typeof widget.name !== "string" || !widget.name)
	{
		return false;
	}
	if (widget.serialize === false)
	{
		return false;
	}
	if (!allow_button && widget.type === "button")
	{
		return false;
	}
	try
	{
		clone_value(widget.value);
		return true;
	}
	catch
	{
		return false;
	}
}

export function get_targetable_widgets(node)
{
	const widgets = Array.isArray(node?.widgets) ? node.widgets : [];
	const entries = [];
	for (let index = 0; index < widgets.length; index += 1)
	{
		const widget = widgets[index];
		if (!is_targetable_widget(widget, false))
		{
			continue;
		}
		entries.push({
			kind: "widget",
			widget,
			index,
			name: widget.name,
			label: typeof widget.label === "string" && widget.label ? widget.label : widget.name,
			type: typeof widget.type === "string" ? widget.type : "",
			duplicate_name: false,
		});
	}

	const name_counts = new Map();
	for (const entry of entries)
	{
		name_counts.set(entry.name, (name_counts.get(entry.name) ?? 0) + 1);
	}
	for (const entry of entries)
	{
		if (name_counts.get(entry.name) > 1)
		{
			entry.duplicate_name = true;
			entry.label = `${entry.label} #${entry.index + 1}`;
		}
	}
	return entries;
}

export function get_node_mode_entry(node)
{
	return {
		kind: "node_mode",
		name: "node_mode",
		label: "Node mode",
		type: "boolean",
		index: -1,
		widget: null,
		duplicate_name: false,
		value: node?.mode === 4,
	};
}

export function get_targetable_controls(node)
{
	return [...get_targetable_widgets(node), get_node_mode_entry(node)];
}

export function create_target(node, widget_entry, root_graph)
{
	if (widget_entry.kind === "node_mode")
	{
		return {
			id: create_id("target"),
			kind: "node_mode",
			graph_id: get_graph_id(node, root_graph),
			node_id: node.id,
			node_label: string_label(node.title, string_label(node.type)),
			value: node.mode === 4,
		};
	}
	return {
		id: create_id("target"),
		kind: "widget",
		graph_id: get_graph_id(node, root_graph),
		node_id: node.id,
		node_label: string_label(node.title, string_label(node.type)),
		widget_name: widget_entry.name,
		widget_label: widget_entry.label,
		widget_type: widget_entry.type,
		widget_index: widget_entry.index,
		widget_use_index: widget_entry.duplicate_name,
		value: clone_value(widget_entry.widget.value),
	};
}

export function same_target_widget(target, node, widget_entry, root_graph)
{
	return target.kind !== "node_mode"
		&& widget_entry.kind !== "node_mode"
		&& target.graph_id === get_graph_id(node, root_graph)
		&& String(target.node_id) === String(node.id)
		&& target.widget_name === widget_entry.name
		&& (!target.widget_type || target.widget_type === widget_entry.type)
		&& (!target.widget_use_index || target.widget_index === widget_entry.index);
}

export function same_target_control(target, node, widget_entry, root_graph)
{
	if (widget_entry.kind === "node_mode")
	{
		return target.kind === "node_mode"
			&& target.graph_id === get_graph_id(node, root_graph)
			&& String(target.node_id) === String(node.id);
	}
	return same_target_widget(target, node, widget_entry, root_graph);
}

function resolve_widget(node, target)
{
	const widgets = Array.isArray(node?.widgets) ? node.widgets : [];
	const matching = [];
	for (let index = 0; index < widgets.length; index += 1)
	{
		const widget = widgets[index];
		if (!widget || widget.name !== target.widget_name)
		{
			continue;
		}
		if (target.widget_type && widget.type !== target.widget_type)
		{
			continue;
		}
		if (!is_targetable_widget(widget, true))
		{
			continue;
		}
		matching.push({ widget, index });
	}

	if (matching.length === 1 && !target.widget_use_index)
	{
		return matching[0].widget;
	}
	if (matching.length > 1 || target.widget_use_index)
	{
		const indexed = matching.find((entry) => entry.index === target.widget_index);
		if (indexed)
		{
			return indexed.widget;
		}
	}
	return null;
}

export function validate_widget_value(value, widget)
{
	if (!widget)
	{
		return { ok: true };
	}
	const widget_type = String(widget.type ?? "").toLocaleLowerCase();
	if (widget_type === "toggle" && typeof value !== "boolean")
	{
		return { ok: false, error: "Expected a boolean value." };
	}
	if ((widget_type === "number" || widget_type === "slider")
		&& (typeof value !== "number" || !Number.isFinite(value)))
	{
		return { ok: false, error: "Expected a finite number." };
	}
	if ((widget_type === "string" || widget_type === "text" || widget_type === "textarea")
		&& typeof value !== "string")
	{
		return { ok: false, error: "Expected a text value." };
	}
	if (widget_type === "combo" && Array.isArray(widget.options?.values)
		&& !widget.options.values.includes(value))
	{
		return { ok: false, error: "Value is not available in this choice list." };
	}
	return { ok: true };
}

export function resolve_target(root_graph, target)
{
	const graph = find_graph(root_graph, target.graph_id);
	if (!graph)
	{
		return {
			target,
			status: "missing_graph",
		};
	}

	const node = find_node(graph, target.node_id);
	if (!node)
	{
		return {
			target,
			status: "missing_node",
			graph,
		};
	}

	if (target.kind === "node_mode")
	{
		return {
			target,
			status: "resolved",
			graph,
			node,
		};
	}

	const widget = resolve_widget(node, target);
	if (!widget)
	{
		return {
			target,
			status: "missing_widget",
			graph,
			node,
		};
	}
	const validation = validate_widget_value(target.value, widget);
	if (!validation.ok)
	{
		return {
			target,
			status: "invalid_value",
			error: validation.error,
			graph,
			node,
			widget,
		};
	}

	return {
		target,
		status: "resolved",
		graph,
		node,
		widget,
	};
}

export function resolve_preset(root_graph, preset)
{
	const resolved = [];
	const missing = [];
	for (const target of preset?.targets ?? [])
	{
		const result = resolve_target(root_graph, target);
		if (result.status === "resolved")
		{
			resolved.push(result);
		}
		else
		{
			missing.push(result);
		}
	}
	return { resolved, missing };
}

export function capture_preset(root_graph, preset)
{
	const resolution = resolve_preset(root_graph, preset);
	for (const entry of resolution.resolved)
	{
		entry.target.node_label = string_label(entry.node.title, string_label(entry.node.type));
		if (entry.target.kind === "node_mode")
		{
			entry.target.value = entry.node.mode === 4;
		}
		else
		{
			entry.target.value = clone_value(entry.widget.value);
			entry.target.widget_label = typeof entry.widget.label === "string" && entry.widget.label
				? entry.widget.label
				: entry.widget.name;
		}
	}
	return {
		captured: resolution.resolved.length,
		missing: resolution.missing,
	};
}

export function apply_preset(root_graph, preset, set_widget, set_node_mode)
{
	const resolution = resolve_preset(root_graph, preset);
	for (const entry of resolution.resolved)
	{
		if (entry.target.kind === "node_mode")
		{
			set_node_mode(entry.node, Boolean(entry.target.value), entry);
		}
		else
		{
			set_widget(entry.widget, clone_value(entry.target.value), entry);
		}
	}
	return {
		applied: resolution.resolved.length,
		missing: resolution.missing,
	};
}

function rebind_target(target, node, widget_entry, root_graph)
{
	if (widget_entry.kind === "node_mode")
	{
		target.kind = "node_mode";
		target.graph_id = get_graph_id(node, root_graph);
		target.node_id = node.id;
		target.node_label = string_label(node.title, string_label(node.type));
		delete target.widget_name;
		delete target.widget_label;
		delete target.widget_type;
		delete target.widget_index;
		delete target.widget_use_index;
		return target;
	}
	target.kind = "widget";
	target.graph_id = get_graph_id(node, root_graph);
	target.node_id = node.id;
	target.node_label = string_label(node.title, string_label(node.type));
	target.widget_name = widget_entry.name;
	target.widget_label = widget_entry.label;
	target.widget_type = widget_entry.type;
	target.widget_index = widget_entry.index;
	target.widget_use_index = widget_entry.duplicate_name;
	return target;
}

export function repair_target(state, preset_id, target_id, node, widget_entry, root_graph)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	const target = preset?.targets.find((candidate) => candidate.id === target_id);
	if (!target)
	{
		return false;
	}

	preset.targets = preset.targets.filter((candidate) =>
		candidate.id === target.id
		|| !same_target_control(candidate, node, widget_entry, root_graph));
	rebind_target(target, node, widget_entry, root_graph);
	return true;
}

export function add_targets_to_preset(state, preset_id, node, selected_widget_entries, root_graph)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return 0;
	}

	let added = 0;
	for (const entry of selected_widget_entries)
	{
		const exists = preset.targets.some((target) => same_target_control(target, node, entry, root_graph));
		if (!exists)
		{
			preset.targets.push(create_target(node, entry, root_graph));
			added += 1;
		}
	}
	return added;
}

export function save_targets_to_preset(state, preset_id, node, selected_widget_entries, root_graph)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return { added: 0, recaptured: 0 };
	}

	let added = 0;
	let recaptured = 0;
	for (const entry of selected_widget_entries)
	{
		const existing = preset.targets.find((target) => same_target_control(target, node, entry, root_graph));
		if (existing)
		{
			existing.node_label = string_label(node.title, string_label(node.type));
			if (entry.kind === "node_mode")
			{
				existing.value = node.mode === 4;
			}
			else
			{
				existing.widget_label = entry.label;
				existing.value = clone_value(entry.widget.value);
			}
			recaptured += 1;
			continue;
		}
		preset.targets.push(create_target(node, entry, root_graph));
		added += 1;
	}
	return { added, recaptured };
}

export function add_graph_to_preset(state, preset_id, root_graph, excluded_node_types = [])
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return { added: 0, recaptured: 0 };
	}

	const excluded = new Set(excluded_node_types);
	let added = 0;
	let recaptured = 0;
	for (const { graph } of collect_graphs(root_graph).values())
	{
		for (const node of get_graph_nodes(graph))
		{
			if (!node || excluded.has(node.type))
			{
				continue;
			}
			const controls = get_targetable_controls(node);
			if (controls.length === 0)
			{
				continue;
			}
			const saved = save_targets_to_preset(state, preset_id, node, controls, root_graph);
			added += saved.added;
			recaptured += saved.recaptured;
		}
	}
	return { added, recaptured };
}

function compile_rule_pattern(pattern, mode, subject)
{
	const normalized = string_label(pattern).trim();
	if (!normalized)
	{
		return { ok: false, error: `Enter a ${subject} pattern.` };
	}
	try
	{
		if (mode === "regex")
		{
			return { ok: true, regex: new RegExp(normalized, "i") };
		}
		const wildcard = normalized
			.replace(/[.+^${}()|[\]\\]/g, "\\$&")
			.replace(/\*/g, ".*")
			.replace(/\?/g, ".");
		return { ok: true, regex: new RegExp(`^${wildcard}$`, "i") };
	}
	catch
	{
		return {
			ok: false,
			error: mode === "regex"
				? `Invalid ${subject} regular expression.`
				: `Invalid ${subject} pattern.`,
		};
	}
}

function compile_batch_rule(rule)
{
	const node_pattern = compile_rule_pattern(rule?.pattern, rule?.mode, "node title");
	if (!node_pattern.ok)
	{
		return node_pattern;
	}
	const input_pattern = string_label(rule?.input_pattern).trim();
	if (!input_pattern)
	{
		return { ok: true, node_regex: node_pattern.regex, input_regex: null };
	}
	const compiled_input = compile_rule_pattern(input_pattern, rule?.mode, "input name");
	if (!compiled_input.ok)
	{
		return compiled_input;
	}
	return {
		ok: true,
		node_regex: node_pattern.regex,
		input_regex: compiled_input.regex,
	};
}

export function preview_batch_rule(root_graph, rule, excluded_node_types = [])
{
	const compiled = compile_batch_rule(rule);
	if (!compiled.ok)
	{
		return {
			ok: false,
			error: compiled.error,
			matches: [],
			nodes: [],
			controls: 0,
		};
	}

	const excluded = new Set(excluded_node_types);
	const matches = [];
	const nodes = [];
	let controls = 0;
	for (const { graph } of collect_graphs(root_graph).values())
	{
		for (const node of get_graph_nodes(graph))
		{
			if (!node || excluded.has(node.type))
			{
				continue;
			}
			const title = string_label(node.title).trim() || string_label(node.type).trim();
			if (!title || !compiled.node_regex.test(title))
			{
				continue;
			}
			const node_controls = get_targetable_controls(node).filter((entry) =>
				!compiled.input_regex || compiled.input_regex.test(entry.name));
			if (node_controls.length === 0)
			{
				continue;
			}
			nodes.push(node);
			matches.push({ node, entries: node_controls });
			controls += node_controls.length;
		}
	}
	return {
		ok: true,
		error: "",
		matches,
		nodes,
		controls,
	};
}

export function add_batch_rule(state, preset_id, pattern, mode = "wildcard", input_pattern = "")
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	const rule = normalize_batch_rule({
		id: create_id("rule"),
		input_pattern,
		mode,
		pattern,
	});
	if (!preset || !rule)
	{
		return null;
	}
	preset.rules ??= [];
	const existing = preset.rules.find((candidate) =>
		candidate.mode === rule.mode
		&& candidate.pattern.toLocaleLowerCase() === rule.pattern.toLocaleLowerCase()
		&& candidate.input_pattern.toLocaleLowerCase() === rule.input_pattern.toLocaleLowerCase());
	if (existing)
	{
		return existing;
	}
	preset.rules.push(rule);
	return rule;
}

export function remove_batch_rule(state, preset_id, rule_id)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset || !Array.isArray(preset.rules))
	{
		return false;
	}
	const index = preset.rules.findIndex((rule) => rule.id === rule_id);
	if (index < 0)
	{
		return false;
	}
	preset.rules.splice(index, 1);
	return true;
}

export function add_batch_rule_matches_to_preset(
	state,
	preset_id,
	rule_id,
	root_graph,
	excluded_node_types = [],
)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	const rule = preset?.rules?.find((candidate) => candidate.id === rule_id);
	if (!preset || !rule)
	{
		return {
			ok: false,
			error: "Rule not found.",
			added: 0,
			recaptured: 0,
			nodes: 0,
			controls: 0,
		};
	}
	const preview = preview_batch_rule(root_graph, rule, excluded_node_types);
	if (!preview.ok)
	{
		return {
			ok: false,
			error: preview.error,
			added: 0,
			recaptured: 0,
			nodes: 0,
			controls: 0,
		};
	}

	let added = 0;
	let recaptured = 0;
	for (const { node, entries } of preview.matches)
	{
		const saved = save_targets_to_preset(state, preset_id, node, entries, root_graph);
		added += saved.added;
		recaptured += saved.recaptured;
	}
	return {
		ok: true,
		error: "",
		added,
		recaptured,
		nodes: preview.nodes.length,
		controls: preview.controls,
	};
}

export function remove_targets_from_node(state, preset_id, node, widget_entries, root_graph)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return 0;
	}
	const before = preset.targets.length;
	preset.targets = preset.targets.filter((target) =>
		!widget_entries.some((entry) => same_target_control(target, node, entry, root_graph)));
	return before - preset.targets.length;
}

export function set_target_value(state, preset_id, target_id, value)
{
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	const target = preset?.targets.find((candidate) => candidate.id === target_id);
	if (!target)
	{
		return false;
	}
	target.value = clone_value(value);
	return true;
}

export function format_target_value(value)
{
	const serialized = JSON.stringify(value);
	if (serialized === undefined)
	{
		return "";
	}
	return serialized.length > 80 ? `${serialized.slice(0, 77)}...` : serialized;
}
