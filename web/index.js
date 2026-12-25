import { app } from "/scripts/app.js";

import {
	PRESET_STATE_KEY,
	add_batch_rule,
	add_batch_rule_matches_to_preset,
	add_graph_to_preset,
	apply_preset,
	capture_preset,
	collect_graphs,
	create_preset,
	create_preset_state,
	delete_preset,
	delete_target,
	duplicate_preset,
	format_target_value,
	get_graph_id,
	get_root_graph,
	get_selected_preset,
	get_node_mode_entry,
	get_targetable_controls,
	get_targetable_widgets,
	normalize_preset_state,
	preview_batch_rule,
	remove_batch_rule,
	remove_targets_from_node,
	rename_preset,
	repair_target,
	resolve_preset,
	save_targets_to_preset,
	same_target_control,
	set_target_value,
	validate_widget_value,
} from "./preset_store.js";

const EXTENSION_NAME = "Sparknight.WorkflowParameterPresets";
const NODE_TYPE = "VirtualWorkflowPresets";
const NODE_TITLE = "Workflow Presets";
const NODE_CATEGORY = "Sparknight";
const NODE_DESCRIPTION = "Save and apply named sets of selected node parameters and execution modes.";
const STYLE_ID = "virtual-workflow-presets-style";
const NODE_VIEW_HEIGHT = 82;

let repair_request = null;
let repair_banner = null;
let active_search_popover = null;
let search_popover_counter = 0;
const last_manager_by_root = new WeakMap();

function create_element(tag_name, class_name = "", text = "")
{
	const element = document.createElement(tag_name);
	if (class_name)
	{
		element.className = class_name;
	}
	if (text)
	{
		element.textContent = text;
	}
	return element;
}

function create_button(text, callback, class_name = "")
{
	const button = create_element("button", class_name, text);
	button.type = "button";
	button.addEventListener("click", callback);
	return button;
}

function close_active_search_popover()
{
	active_search_popover?.close();
}

function add_styles()
{
	if (document.getElementById(STYLE_ID))
	{
		return;
	}
	const link = document.createElement("link");
	link.id = STYLE_ID;
	link.rel = "stylesheet";
	link.href = "/extensions/ComfyUI-WorkflowParameterPresets/style.css";
	document.head.appendChild(link);
}

function get_manager_state(manager)
{
	return normalize_preset_state(manager?.properties?.[PRESET_STATE_KEY]);
}

function get_manager_nodes(root_graph)
{
	const managers = [];
	for (const { graph } of collect_graphs(root_graph).values())
	{
		for (const node of graph?.nodes ?? graph?._nodes ?? [])
		{
			if (node?.type === NODE_TYPE)
			{
				managers.push(node);
			}
		}
	}
	return managers;
}

function remember_manager(manager)
{
	const root_graph = get_root_graph(manager?.graph);
	if (root_graph)
	{
		last_manager_by_root.set(root_graph, manager);
	}
}

function get_context_manager(root_graph)
{
	const managers = get_manager_nodes(root_graph);
	if (managers.length === 0)
	{
		return null;
	}
	const remembered = last_manager_by_root.get(root_graph);
	if (remembered && managers.includes(remembered) && get_selected_preset(get_manager_state(remembered)))
	{
		return remembered;
	}
	return managers.find((manager) => get_selected_preset(get_manager_state(manager))) ?? managers[0];
}

function get_manager_key(manager)
{
	const root_graph = get_root_graph(manager.graph);
	const graph_id = manager.graph === root_graph ? "root" : String(manager.graph?.id ?? "unknown");
	return `${graph_id}:${String(manager.id)}`;
}

function refresh_manager_views(root_graph = app.graph)
{
	for (const manager of get_manager_nodes(root_graph))
	{
		manager._virtualWorkflowPresetsRender?.();
	}
}

function notify(message, severity = "info")
{
	const life = severity === "error" ? 8000 : severity === "warning" ? 6000 : 4000;
	app.extensionManager?.toast?.add?.({
		severity,
		summary: NODE_TITLE,
		detail: message,
		life,
	});
}

function run_graph_transaction(manager, mutate)
{
	const root_graph = get_root_graph(manager?.graph);
	const canvas = app.canvas;

	if (!root_graph)
	{
		mutate();
		return;
	}

	let result;
	try
	{
		canvas?.emitBeforeChange?.();
		root_graph.beforeChange?.();
		result = mutate();
	}
	finally
	{
		root_graph.afterChange?.();
		canvas?.emitAfterChange?.();
		root_graph.setDirtyCanvas?.(true, true);
		refresh_manager_views(root_graph);
	}
	return result;
}

function commit_manager_state(manager, mutate)
{
	const current_state = get_manager_state(manager);
	const previous_json = JSON.stringify(current_state);
	const next_state = normalize_preset_state(current_state);
	mutate(next_state);
	if (JSON.stringify(next_state) === previous_json)
	{
		return false;
	}

	run_graph_transaction(manager, () =>
	{
		manager.properties[PRESET_STATE_KEY] = next_state;
	});
	return true;
}

function set_selected_preset(manager, preset_id)
{
	const state = get_manager_state(manager);
	if (!state.presets.some((preset) => preset.id === preset_id))
	{
		return;
	}
	state.selected_preset_id = preset_id;
	manager.properties[PRESET_STATE_KEY] = state;
	remember_manager(manager);
	manager._virtualWorkflowPresetsRender?.();
}

function set_widget_value(widget, value, entry)
{
	const options = {
		canvas: app.canvas,
		node: entry.node,
		source: "workflow-presets",
	};
	if (typeof widget.setValue === "function")
	{
		widget.setValue(value, options);
		return;
	}

	const old_value = widget.value;
	widget.value = value;
	widget.callback?.(value, app.canvas, entry.node, options);
	entry.node.onWidgetChanged?.(widget.name, value, old_value, widget);
}

function set_node_mode(node, bypassed)
{
	const mode = bypassed ? 4 : 0;
	if (typeof node.changeMode === "function")
	{
		node.changeMode(mode);
	}
	else
	{
		node.mode = mode;
		node.onModeChange?.(mode);
	}
	node.setDirtyCanvas?.(true, true);
}

function apply_manager_preset(manager, preset_id)
{
	const root_graph = get_root_graph(manager.graph);
	const state = get_manager_state(manager);
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return;
	}

	const resolution = resolve_preset(root_graph, preset);
	if (resolution.resolved.length === 0)
	{
		notify(
			resolution.missing.length
				? `No targets in "${preset.name}" could be found.`
				: `"${preset.name}" has no targets.`,
			"warning",
		);
		return;
	}

	const failures = [];
	run_graph_transaction(manager, () =>
	{
		return apply_preset(root_graph, preset, (widget, value, entry) =>
		{
			try
			{
				set_widget_value(widget, value, entry);
			}
			catch (error)
			{
				failures.push(`${entry.target.node_label} / ${entry.target.widget_label}: ${error.message}`);
			}
		}, (node, bypassed, entry) =>
		{
			try
			{
				set_node_mode(node, bypassed, entry);
			}
			catch (error)
			{
				failures.push(`${entry.target.node_label} / bypass: ${error.message}`);
			}
		});
	});

	const applied = resolution.resolved.length - failures.length;
	if (failures.length > 0)
	{
		notify(`Applied ${applied} of ${resolution.resolved.length} values; ${failures.length} failed.`, "error");
		return;
	}
	if (resolution.missing.length > 0)
	{
		notify(
			`Applied ${applied} value${applied === 1 ? "" : "s"} from "${preset.name}"; ${resolution.missing.length} target${resolution.missing.length === 1 ? " is" : "s are"} missing.`,
			"warning",
		);
		return;
	}
	notify(`Applied "${preset.name}".`, "success");
}

function update_manager_preset(manager, preset_id)
{
	const root_graph = get_root_graph(manager.graph);
	let result;
	commit_manager_state(manager, (state) =>
	{
		const preset = state.presets.find((candidate) => candidate.id === preset_id);
		if (preset)
		{
			result = capture_preset(root_graph, preset);
		}
	});
	if (!result)
	{
		return;
	}
	if (result.missing.length > 0)
	{
		notify(
			`Updated ${result.captured} value${result.captured === 1 ? "" : "s"}; ${result.missing.length} target${result.missing.length === 1 ? " is" : "s are"} missing.`,
			"warning",
		);
		return;
	}
	notify(`Updated ${result.captured} value${result.captured === 1 ? "" : "s"}.`, "success");
}

function create_dialog({ title, subtitle = "", compact = false })
{
	const dialog = create_element(
		"dialog",
		compact ? "vwp-dialog vwp-dialog-compact" : "vwp-dialog vwp-dialog-large",
	);
	const form = create_element("form", "vwp-dialog-form");
	const header = create_element("header", "vwp-dialog-header");
	const header_text = create_element("div", "vwp-dialog-header-text");
	const heading = create_element("h2", "vwp-dialog-title", title);
	header_text.appendChild(heading);
	let subtitle_element = null;
	if (subtitle)
	{
		subtitle_element = create_element("p", "vwp-dialog-subtitle", subtitle);
		header_text.appendChild(subtitle_element);
	}
	const body = create_element("div", "vwp-dialog-body");
	const error = create_element("div", "vwp-dialog-error");
	error.hidden = true;
	const footer = create_element("footer", "vwp-dialog-footer");
	form.append(header, body, error, footer);
	dialog.appendChild(form);
	document.body.appendChild(dialog);

	const close = () =>
	{
		if (dialog.open)
		{
			dialog.close();
		}
	};
	const close_button = create_button("", close, "vwp-dialog-close");
	const close_icon = create_element("i", "icon-[lucide--x]");
	close_icon.setAttribute("aria-hidden", "true");
	close_button.appendChild(close_icon);
	close_button.title = "Close dialog";
	close_button.setAttribute("aria-label", "Close dialog");
	header.append(header_text, close_button);
	dialog.addEventListener("close", () =>
	{
		dialog.remove();
	});
	let backdrop_pointer_down = false;
	let backdrop_pointer_up = false;
	dialog.addEventListener("pointerdown", (event) =>
	{
		backdrop_pointer_down = event.target === dialog;
	});
	dialog.addEventListener("pointerup", (event) =>
	{
		backdrop_pointer_up = event.target === dialog;
	});
	dialog.addEventListener("click", (event) =>
	{
		if (backdrop_pointer_down && backdrop_pointer_up && event.target === dialog)
		{
			close();
		}
		backdrop_pointer_down = false;
		backdrop_pointer_up = false;
	});
	dialog.addEventListener("pointercancel", () =>
	{
		backdrop_pointer_down = false;
		backdrop_pointer_up = false;
	});
	form.addEventListener("submit", (event) =>
	{
		event.preventDefault();
	});

	const set_error = (message) =>
	{
		error.textContent = message ?? "";
		error.hidden = !message;
	};

	dialog.tabIndex = -1;
	dialog.showModal();
	dialog.focus();
	const set_subtitle = (message) =>
	{
		if (subtitle_element)
		{
			subtitle_element.textContent = message;
		}
	};

	return { dialog, form, body, footer, close, set_error, set_subtitle };
}

function get_node_display_name(node)
{
	return node?.title || node?.type || "Node";
}

function widget_entries_match(left, right)
{
	if (!left || !right || left.kind !== right.kind)
	{
		return false;
	}
	if (left.kind === "node_mode")
	{
		return true;
	}
	if (left.name !== right.name || left.type !== right.type)
	{
		return false;
	}
	return !left.duplicate_name || left.index === right.index;
}

function create_boolean_switch({ checked = false, label, on_change })
{
	const control = create_element("button", "vwp-switch");
	control.type = "button";
	control.setAttribute("role", "switch");
	control.setAttribute("aria-label", label);
	const track = create_element("span", "vwp-switch-track");
	track.appendChild(create_element("span", "vwp-switch-thumb"));
	control.appendChild(track);
	let value = Boolean(checked);
	const set_checked = (next, notify = false) =>
	{
		value = Boolean(next);
		control.setAttribute("aria-checked", String(value));
		if (notify)
		{
			on_change?.(value);
		}
	};
	control.addEventListener("click", () => set_checked(!value, true));
	set_checked(value);
	return {
		element: control,
		get checked()
		{
			return value;
		},
		set_checked,
	};
}

function get_control_entry_key(entry)
{
	return entry.kind === "node_mode"
		? "node_mode"
		: `${entry.name}:${entry.type}:${entry.index}`;
}

function get_editor_entry_key(node, entry, root_graph)
{
	return `${get_graph_id(node, root_graph) ?? "root"}:${String(node.id)}:${get_control_entry_key(entry)}`;
}

function get_destination_key(manager, preset)
{
	return `${get_manager_key(manager)}::${preset.id}`;
}

function get_selected_destinations(root_graph, destination_keys)
{
	const destinations = [];
	for (const manager of get_manager_nodes(root_graph))
	{
		for (const preset of get_manager_state(manager).presets)
		{
			const key = get_destination_key(manager, preset);
			if (destination_keys.has(key))
			{
				destinations.push({ key, manager, preset });
			}
		}
	}
	return destinations;
}

function group_control_items_by_node(items)
{
	const grouped = new Map();
	for (const item of items)
	{
		let entries = grouped.get(item.node);
		if (!entries)
		{
			entries = [];
			grouped.set(item.node, entries);
		}
		entries.push(item.entry);
	}
	return grouped;
}

function commit_bulk_selection(primary_manager, destinations, checked_items, unchecked_items, root_graph)
{
	const by_manager = new Map();
	for (const destination of destinations)
	{
		let preset_ids = by_manager.get(destination.manager);
		if (!preset_ids)
		{
			preset_ids = new Set();
			by_manager.set(destination.manager, preset_ids);
		}
		preset_ids.add(destination.preset.id);
	}

	const checked_by_node = group_control_items_by_node(checked_items);
	const unchecked_by_node = group_control_items_by_node(unchecked_items);
	let added = 0;
	let recaptured = 0;
	let removed = 0;
	run_graph_transaction(primary_manager, () =>
	{
		for (const [manager, preset_ids] of by_manager)
		{
			const state = get_manager_state(manager);
			for (const preset_id of preset_ids)
			{
				for (const [node, unchecked_entries] of unchecked_by_node)
				{
					removed += remove_targets_from_node(state, preset_id, node, unchecked_entries, root_graph);
				}
				for (const [node, checked_entries] of checked_by_node)
				{
					const saved = save_targets_to_preset(state, preset_id, node, checked_entries, root_graph);
					added += saved.added;
					recaptured += saved.recaptured;
				}
			}
			manager.properties[PRESET_STATE_KEY] = state;
		}
	});
	return { added, recaptured, removed };
}

function open_new_preset_dialog(manager)
{
	const root_graph = get_root_graph(manager.graph);
	const view = create_dialog({
		title: "New preset",
		subtitle: "Create a named snapshot for this workflow.",
		compact: true,
	});
	const name_field = create_element("label", "vwp-new-preset-field");
	name_field.appendChild(create_element("span", "vwp-new-preset-label", "Preset name"));
	const name_input = document.createElement("input");
	name_input.type = "text";
	name_input.className = "vwp-input";
	name_input.autocomplete = "off";
	name_field.appendChild(name_input);

	const capture_row = create_element("div", "vwp-new-preset-capture");
	const capture_copy = create_element("div", "vwp-new-preset-copy");
	capture_copy.appendChild(create_element("strong", "", "Capture entire workflow"));
	capture_copy.appendChild(create_element(
		"span",
		"",
		"Include every supported input and bypass state across the workflow and its subgraphs.",
	));
	let capture_entire_workflow = false;
	const capture_control = create_boolean_switch({
		checked: false,
		label: "Capture entire workflow",
		on_change: (checked) =>
		{
			capture_entire_workflow = checked;
		},
	});
	capture_row.append(capture_copy, capture_control.element);
	view.body.append(name_field, capture_row);

	const create = () =>
	{
		const name = name_input.value.trim();
		if (!name)
		{
			view.set_error("Enter a preset name.");
			name_input.focus();
			return;
		}

		let created = null;
		let captured = { added: 0, recaptured: 0 };
		commit_manager_state(manager, (next_state) =>
		{
			created = create_preset(next_state, name);
			if (capture_entire_workflow)
			{
				captured = add_graph_to_preset(next_state, created.id, root_graph, [NODE_TYPE]);
			}
		});
		if (!created)
		{
			view.set_error("Could not create the preset.");
			return;
		}
		view.close();
		remember_manager(manager);
		notify(
			capture_entire_workflow
				? `Created "${created.name}" with ${captured.added} input${captured.added === 1 ? "" : "s"} from the entire workflow.`
				: `Created "${created.name}". Right-click a node and choose Workflow Presets to add inputs.`,
			"success",
		);
	};

	name_input.addEventListener("keydown", (event) =>
	{
		if (event.key === "Enter")
		{
			event.preventDefault();
			create();
		}
	});
	view.footer.append(
		create_button("Cancel", view.close, "vwp-button"),
		create_button("Create", create, "vwp-button vwp-button-primary"),
	);
	name_input.focus();
}

function open_preset_editor({ node = null, nodes = null, initial_entry = null, manager = null, preset_id = null })
{
	const requested_nodes = Array.isArray(nodes) && nodes.length > 0 ? nodes : node ? [node] : [];
	const editor_nodes = [];
	for (const candidate of requested_nodes)
	{
		if (candidate && !editor_nodes.includes(candidate))
		{
			editor_nodes.push(candidate);
		}
	}
	if (editor_nodes.length === 0)
	{
		return;
	}
	const root_graph = get_root_graph(editor_nodes[0].graph);
	if (!root_graph)
	{
		return;
	}
	const managers = get_manager_nodes(root_graph);
	const active_manager = manager ?? get_context_manager(root_graph);
	const manager_state = active_manager ? get_manager_state(active_manager) : null;
	const current_preset = preset_id
		? manager_state?.presets.find((preset) => preset.id === preset_id) ?? null
		: get_selected_preset(manager_state);
	const control_groups = editor_nodes
		.map((editor_node) =>
		{
			const label = get_node_display_name(editor_node);
			return {
				node: editor_node,
				label,
				items: get_targetable_controls(editor_node).map((entry) =>
				{
					const key = get_editor_entry_key(editor_node, entry, root_graph);
					return { node: editor_node, entry, key };
				}),
			};
		})
		.sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: "base" }));
	const entries = control_groups.flatMap((group) => group.items);
	const destination_keys = new Set();
	if (active_manager && current_preset)
	{
		destination_keys.add(get_destination_key(active_manager, current_preset));
	}
	const widget_choices = new Map();
	for (const { node: entry_node, entry, key } of entries)
	{
		widget_choices.set(
			key,
			Boolean(current_preset) && (
				(initial_entry && entry_node === node && widget_entries_match(entry, initial_entry))
				|| current_preset.targets.some((target) => same_target_control(target, entry_node, entry, root_graph))
			),
		);
	}

	const dialog_title = editor_nodes.length === 1
		? `Widgets in ${get_node_display_name(editor_nodes[0])}`
		: `Widgets in ${editor_nodes.length} selected nodes`;
	const view = create_dialog({
		title: dialog_title,
		subtitle: "Choose which widgets to include, then use Presets to choose where the change is applied.",
	});
	view.body.classList.add("vwp-editor-body");

	const tabs = create_element("div", "vwp-dialog-tabs");
	tabs.setAttribute("role", "tablist");
	const widgets_tab = create_button("Widgets", () => set_tab("widgets"), "vwp-tab");
	const presets_tab = create_button("Presets", () => set_tab("presets"), "vwp-tab");
	widgets_tab.setAttribute("role", "tab");
	presets_tab.setAttribute("role", "tab");
	tabs.append(widgets_tab, presets_tab);
	view.form.insertBefore(tabs, view.body);

	let active_tab = current_preset ? "widgets" : "presets";
	let tab_switches = [];

	const update_tab_labels = () =>
	{
		presets_tab.textContent = `Presets (${destination_keys.size})`;
		widgets_tab.classList.toggle("is-active", active_tab === "widgets");
		presets_tab.classList.toggle("is-active", active_tab === "presets");
		widgets_tab.setAttribute("aria-selected", String(active_tab === "widgets"));
		presets_tab.setAttribute("aria-selected", String(active_tab === "presets"));
	};

	const render_widgets = () =>
	{
		tab_switches = [];
		const create_row = ({ node: entry_node, entry, key }) =>
		{
			const row = create_element("div", "vwp-check-row");
			const control_label = control_groups.length > 1
				? `${get_node_display_name(entry_node)}: ${entry.label}`
				: entry.label;
			const control = create_boolean_switch({
				checked: widget_choices.get(key),
				label: control_label,
				on_change: (checked) => widget_choices.set(key, checked),
			});
			const text = create_element("div", "vwp-check-text");
			text.appendChild(create_element("span", "vwp-check-name", entry.label));
			const current_value = entry.kind === "node_mode"
				? (entry.value ? "Bypass" : "Active")
				: format_target_value(entry.widget.value);
			text.appendChild(create_element("code", "vwp-target-value", current_value));
			row.append(control.element, text);
			tab_switches.push(control);
			return row;
		};
		if (control_groups.length === 1)
		{
			const list = create_element("div", "vwp-check-list");
			for (const item of control_groups[0].items)
			{
				list.appendChild(create_row(item));
			}
			view.body.replaceChildren(list);
			return;
		}

		const group_container = create_element("div", "vwp-editor-groups");
		for (const group of control_groups)
		{
			const section = create_element("section", "vwp-target-group");
			section.setAttribute("aria-label", group.label);
			const header = create_element("header", "vwp-target-group-header");
			const heading = create_element("div", "vwp-target-group-heading");
			heading.appendChild(create_element("strong", "vwp-target-group-name", group.label));
			heading.appendChild(create_element(
				"span",
				"vwp-target-group-count",
				`${group.items.length} input${group.items.length === 1 ? "" : "s"}`,
			));
			header.appendChild(heading);
			const list = create_element("div", "vwp-check-list");
			for (const item of group.items)
			{
				list.appendChild(create_row(item));
			}
			section.append(header, list);
			group_container.appendChild(section);
		}
		view.body.replaceChildren(group_container);
	};

	const render_presets = () =>
	{
		const content = create_element("div", "vwp-preset-destinations");
		tab_switches = [];
		if (managers.length === 0)
		{
			content.appendChild(create_element("p", "vwp-empty-state", "Add a Workflow Presets node first."));
			view.body.replaceChildren(content);
			return;
		}
		for (const manager of managers)
		{
			const presets = get_manager_state(manager).presets
				.slice()
				.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
			if (managers.length > 1)
			{
				content.appendChild(create_element("h3", "vwp-destination-heading", get_node_display_name(manager)));
			}
			if (presets.length === 0)
			{
				content.appendChild(create_element("p", "vwp-empty-state", "No presets on this node."));
				continue;
			}
			const list = create_element("div", "vwp-check-list");
			for (const preset of presets)
			{
				const key = get_destination_key(manager, preset);
				const row = create_element("div", "vwp-check-row");
				const control = create_boolean_switch({
					checked: destination_keys.has(key),
					label: `Edit ${preset.name}`,
					on_change: (checked) =>
					{
						if (checked)
						{
							destination_keys.add(key);
							remember_manager(manager);
						}
						else
						{
							destination_keys.delete(key);
						}
						update_tab_labels();
					},
				});
				const text = create_element("div", "vwp-check-text");
				const name_row = create_element("span", "vwp-check-name");
				name_row.appendChild(document.createTextNode(preset.name));
				if (manager === active_manager && preset.id === current_preset?.id)
				{
					name_row.appendChild(create_element("span", "vwp-destination-current", "current"));
				}
				text.appendChild(name_row);
				text.appendChild(create_element(
					"span",
					"vwp-target-value",
					`${preset.targets.length} target${preset.targets.length === 1 ? "" : "s"}`,
				));
				row.append(control.element, text);
				list.appendChild(row);
				tab_switches.push(control);
			}
			content.appendChild(list);
		}
		view.body.replaceChildren(content);
	};

	const render_tab = () =>
	{
		update_tab_labels();
		if (active_tab === "widgets")
		{
			render_widgets();
		}
		else
		{
			render_presets();
		}
	};

	function set_tab(tab)
	{
		active_tab = tab;
		view.set_error("");
		render_tab();
	}

	const toggle_all = create_button("Toggle all", () =>
	{
		const all_checked = tab_switches.every((control) => control.checked);
		for (const control of tab_switches)
		{
			control.set_checked(!all_checked, true);
		}
	}, "vwp-button vwp-footer-start");

	view.footer.append(
		toggle_all,
		create_button("Save", () =>
		{
			const destinations = get_selected_destinations(root_graph, destination_keys);
			if (destinations.length === 0)
			{
				set_tab("presets");
				view.set_error("Choose at least one preset.");
				return;
			}
			const checked_items = entries.filter((item) => widget_choices.get(item.key));
			const unchecked_items = entries.filter((item) => !widget_choices.get(item.key));
			const changes = commit_bulk_selection(
				destinations[0].manager,
				destinations,
				checked_items,
				unchecked_items,
				root_graph,
			);
			view.close();

			const parts = [];
			if (changes.added)
			{
				parts.push(`added ${changes.added}`);
			}
			if (changes.recaptured)
			{
				parts.push(`recaptured ${changes.recaptured}`);
			}
			if (changes.removed)
			{
				parts.push(`removed ${changes.removed}`);
			}
			notify(
				parts.length
					? `Saved ${destinations.length} preset${destinations.length === 1 ? "" : "s"}: ${parts.join(", ")}.`
					: "No changes.",
				"success",
			);
		}, "vwp-button vwp-button-primary"),
	);
	render_tab();
}

function missing_status_text(status)
{
	switch (status)
	{
		case "missing_graph":
			return "Subgraph is missing";
		case "missing_node":
			return "Node is missing";
		case "missing_widget":
			return "Widget is missing or no longer serializable";
		case "invalid_value":
			return "Stored value is incompatible with this widget";
		default:
			return "Target is missing";
	}
}

function clear_repair_request()
{
	repair_request = null;
	repair_banner?.remove();
	repair_banner = null;
}

function show_repair_banner()
{
	repair_banner?.remove();
	repair_banner = create_element("div", "vwp-repair-banner");
	repair_banner.setAttribute("role", "status");
	const preset = repair_request.preset;
	const target = repair_request.target;
	const text = create_element(
		"span",
		"vwp-repair-text",
		`Rebind "${preset.name} / ${target.node_label || target.widget_name}": right-click a node, then choose Repair from the top-level context menu.`,
	);
	const cancel = create_button("Cancel", () =>
	{
		clear_repair_request();
		refresh_manager_views();
	}, "vwp-button");
	repair_banner.append(text, cancel);
	document.body.appendChild(repair_banner);
}

function start_repair(manager, preset_id, target_id)
{
	const state = get_manager_state(manager);
	const preset = state.presets.find((candidate) => candidate.id === preset_id);
	const target = preset?.targets.find((candidate) => candidate.id === target_id);
	if (!preset || !target)
	{
		return;
	}
	repair_request = {
		manager,
		preset,
		target,
	};
	show_repair_banner();
}

function open_repair_picker(node, initial_entry = null)
{
	if (!repair_request)
	{
		return;
	}
	const { manager, preset, target } = repair_request;
	const entries = target.kind === "node_mode"
		? [get_node_mode_entry(node)]
		: get_targetable_widgets(node);
	if (entries.length === 0)
	{
		notify("This node has no serializable widgets.", "warning");
		return;
	}

	const view = create_dialog({
		title: "Choose replacement widget",
		subtitle: `The stored value for "${preset.name} / ${target.node_label || target.widget_name}" will be kept.`,
	});
	const list = create_element("div", "vwp-check-list");
	const rows = [];
	for (const entry of entries)
	{
		const label = create_element("label", "vwp-check-row");
		const input = document.createElement("input");
		input.type = "radio";
		input.name = "vwp-repair-widget";
		input.checked = widget_entries_match(entry, initial_entry);
		label.append(input, create_element("span", "", entry.label));
		list.appendChild(label);
		rows.push({ entry, input });
	}
	view.body.appendChild(list);

	view.footer.append(
		create_button("Cancel", () =>
		{
			view.close();
			clear_repair_request();
		}, "vwp-button"),
		create_button("Rebind", () =>
		{
			const selected = rows.find((row) => row.input.checked);
			if (!selected)
			{
				view.set_error("Choose a replacement widget.");
				return;
			}
			const root_graph = get_root_graph(node.graph);
			commit_manager_state(manager, (state) =>
			{
				repair_target(state, preset.id, target.id, node, selected.entry, root_graph);
			});
			view.close();
			clear_repair_request();
			notify(`Rebound "${preset.name} / ${target.node_label || target.widget_name}".`, "success");
		}, "vwp-button vwp-button-primary"),
	);
}

function create_svg_icon(path_data)
{
	const namespace = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(namespace, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");
	for (const data of path_data)
	{
		const path = document.createElementNS(namespace, "path");
		path.setAttribute("d", data);
		svg.appendChild(path);
	}
	return svg;
}

function create_trash_icon()
{
	return create_svg_icon([
		"M3 6h18",
		"M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6",
		"M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",
		"M10 11v6",
		"M14 11v6",
	]);
}

function create_widgets_icon()
{
	return create_svg_icon([
		"m3 17 2 2 4-4",
		"m3 7 2 2 4-4",
		"M13 6h8",
		"M13 12h8",
		"M13 18h8",
	]);
}

function create_picker_icon()
{
	return create_svg_icon([
		"M22 12h-4",
		"M6 12H2",
		"M12 6V2",
		"M12 22v-4",
		"M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
	]);
}

function create_refresh_icon()
{
	return create_svg_icon([
		"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
		"M21 3v5h-5",
		"M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
		"M8 16H3v5",
	]);
}

function get_target_group_key(target)
{
	return `${target.graph_id ?? "root"}:${String(target.node_id)}`;
}

function get_target_group_label(entry)
{
	return entry.node?.title
		|| entry.target.node_label
		|| `Node ${entry.target.node_id}`;
}

function get_target_child_label(entry)
{
	const target = entry.target;
	if (target.kind === "node_mode")
	{
		return "Node mode";
	}
	return entry.widget?.label
		|| entry.widget?.name
		|| target.widget_label
		|| target.widget_name
		|| "Value";
}

function set_editor_error(error_element, message)
{
	error_element.textContent = message ?? "";
	error_element.hidden = !message;
}

function create_target_value_editor(target, entry, on_commit)
{
	const error_element = create_element("div", "vwp-target-editor-error");
	error_element.hidden = true;
	const widget = entry?.widget ?? null;
	const value = target.value;
	const field_label = target.kind === "node_mode"
		? "Bypass node"
		: widget?.label || target.widget_label || target.widget_name || "Value";
	const widget_type = target.kind === "node_mode"
		? "boolean"
		: String(widget?.type || typeof value || "");
	const commit = (next_value) =>
	{
		const validation = validate_widget_value(next_value, widget);
		if (!validation.ok)
		{
			set_editor_error(error_element, validation.error);
			return false;
		}
		set_editor_error(error_element, "");
		on_commit(next_value);
		return true;
	};

	const wrap = (control) =>
	{
		const container = create_element("div", "vwp-target-editor");
		container.dataset.widgetType = widget_type;
		container.append(control, error_element);
		return container;
	};

	if (target.kind === "node_mode" || widget?.type === "toggle" || typeof value === "boolean")
	{
		const control = create_boolean_switch({
			checked: Boolean(value),
			label: field_label,
			on_change: (checked) => commit(checked),
		});
		return wrap(control.element);
	}

	if (widget?.type === "number" || widget?.type === "slider" || typeof value === "number")
	{
		const input = document.createElement("input");
		input.type = "number";
		input.className = "vwp-input vwp-number-input";
		input.value = String(value);
		input.setAttribute("aria-label", field_label);
		const options = widget?.options ?? {};
		if (Number.isFinite(options.min))
		{
			input.min = String(options.min);
		}
		if (Number.isFinite(options.max))
		{
			input.max = String(options.max);
		}
		input.step = options.precision === 0 ? "1" : String(options.step2 ?? options.step ?? "any");
		const step_value = Number.isFinite(options.step2) && options.step2 > 0
			? options.step2
			: Number.isFinite(options.step) && options.step > 0
				? options.step
				: 1;
		const normalize_number = (number) =>
		{
			let normalized = number;
			if (Number.isFinite(options.min))
			{
				normalized = Math.max(options.min, normalized);
			}
			if (Number.isFinite(options.max))
			{
				normalized = Math.min(options.max, normalized);
			}
			if (Number.isInteger(options.precision))
			{
				normalized = Number(normalized.toFixed(Math.max(0, Math.min(10, options.precision))));
			}
			return normalized;
		};
		const apply_number = (number) =>
		{
			const normalized = normalize_number(number);
			const previous = input.value;
			input.value = String(normalized);
			if (commit(normalized))
			{
				return true;
			}
			input.value = previous;
			return false;
		};
		const step_number = (direction) =>
		{
			const parsed = Number(input.value);
			if (input.value.trim() === "" || !Number.isFinite(parsed))
			{
				set_editor_error(error_element, "Enter a finite number first.");
				return;
			}
			apply_number(parsed + direction * step_value);
		};
		input.addEventListener("change", () =>
		{
			const parsed = Number(input.value);
			if (input.value.trim() === "" || !Number.isFinite(parsed))
			{
				set_editor_error(error_element, "Enter a finite number.");
				return;
			}
			if (options.precision === 0 && !Number.isInteger(parsed))
			{
				set_editor_error(error_element, "This widget requires a whole number.");
				return;
			}
			apply_number(parsed);
		});
		const field = create_element("div", "vwp-number-field");
		const decrease = create_button("−", () => step_number(-1), "vwp-number-step");
		decrease.title = `Decrease ${field_label}`;
		decrease.setAttribute("aria-label", `Decrease ${field_label}`);
		const increase = create_button("+", () => step_number(1), "vwp-number-step");
		increase.title = `Increase ${field_label}`;
		increase.setAttribute("aria-label", `Increase ${field_label}`);
		field.append(decrease, input, increase);
		return wrap(field);
	}

	if (widget?.type === "combo" && Array.isArray(widget.options?.values))
	{
		const values = widget.options.values.slice();
		const options = values.map((option_value) => ({
			value: option_value,
			label: String(option_value),
		}));
		if (!values.includes(value))
		{
			options.push({
				value,
				label: `${String(value)} (unavailable)`,
				disabled: true,
			});
		}
		const selected_option = options.find((option) => option.value === value);
		const combo = create_element("div", "vwp-combo");
		const trigger = create_button(
			selected_option?.label ?? String(value),
			() => open_searchable_options({
				trigger,
				options,
				selected_value: value,
				on_select: (next_value) => commit(next_value),
				search_placeholder: `Search ${field_label}`,
				empty_text: "No matching values",
				list_label: field_label,
			}),
			"vwp-combo-trigger",
		);
		trigger.setAttribute("role", "combobox");
		trigger.setAttribute("aria-haspopup", "listbox");
		trigger.setAttribute("aria-expanded", "false");
		trigger.setAttribute("aria-label", field_label);
		trigger.appendChild(create_element("span", "vwp-combo-chevron"));
		trigger.addEventListener("keydown", (event) =>
		{
			if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")
			{
				event.preventDefault();
				trigger.click();
			}
		});
		combo.appendChild(trigger);
		return wrap(combo);
	}

	if (typeof value === "string" || widget?.type === "string" || widget?.type === "text" || widget?.type === "textarea")
	{
		const long_text = typeof value === "string" && (value.length > 80 || value.includes("\n"));
		const input = document.createElement(long_text ? "textarea" : "input");
		if (!long_text)
		{
			input.type = "text";
		}
		input.className = long_text ? "vwp-input vwp-textarea" : "vwp-input";
		input.value = typeof value === "string" ? value : "";
		input.setAttribute("aria-label", field_label);
		input.addEventListener("change", () =>
		{
			commit(input.value);
		});
		return wrap(input);
	}

	const textarea = document.createElement("textarea");
	textarea.className = "vwp-input vwp-textarea vwp-json-input";
	textarea.value = JSON.stringify(value, null, 2);
	textarea.spellcheck = false;
	textarea.setAttribute("aria-label", `${field_label} JSON`);
	textarea.addEventListener("change", () =>
	{
		let parsed;
		try
		{
			parsed = JSON.parse(textarea.value);
		}
		catch
		{
			set_editor_error(error_element, "Enter valid JSON.");
			return;
		}
		if (Array.isArray(value) && !Array.isArray(parsed))
		{
			set_editor_error(error_element, "Expected a JSON array.");
			return;
		}
		if (value && typeof value === "object" && !Array.isArray(value)
			&& (!parsed || typeof parsed !== "object" || Array.isArray(parsed)))
		{
			set_editor_error(error_element, "Expected a JSON object.");
			return;
		}
		if (commit(parsed))
		{
			textarea.value = JSON.stringify(parsed, null, 2);
		}
	});
	return wrap(textarea);
}

function open_preset_edit_dialog(manager, preset_id)
{
	remember_manager(manager);
	const root_graph = get_root_graph(manager.graph);
	let preset = get_manager_state(manager).presets.find((candidate) => candidate.id === preset_id);
	if (!preset)
	{
		return;
	}

	const view = create_dialog({
		title: "Edit Preset",
		subtitle: "",
	});

	const name_row = create_element("label", "vwp-details-name-row");
	name_row.appendChild(create_element("span", "vwp-details-name-label", "Preset name"));
	const name_input = document.createElement("input");
	name_input.type = "text";
	name_input.className = "vwp-input";
	name_input.value = preset.name;
	name_input.autocomplete = "off";
	name_row.appendChild(name_input);
	view.form.insertBefore(name_row, view.body);

	let rename_timer = 0;
	const commit_name = (revert_empty = true) =>
	{
		if (rename_timer)
		{
			window.clearTimeout(rename_timer);
			rename_timer = 0;
		}
		const requested_name = name_input.value.trim();
		if (!requested_name)
		{
			if (revert_empty && preset)
			{
				name_input.value = preset.name;
			}
			return;
		}
		commit_manager_state(manager, (next_state) =>
		{
			rename_preset(next_state, preset_id, requested_name);
		});
		preset = get_manager_state(manager).presets.find((candidate) => candidate.id === preset_id);
		if (preset)
		{
			name_input.value = preset.name;
		}
	};
	name_input.addEventListener("input", () =>
	{
		if (rename_timer)
		{
			window.clearTimeout(rename_timer);
		}
		rename_timer = window.setTimeout(() => commit_name(false), 250);
	});
	name_input.addEventListener("change", () => commit_name(true));
	name_input.addEventListener("keydown", (event) =>
	{
		if (event.key === "Enter")
		{
			event.preventDefault();
			commit_name(true);
			name_input.blur();
		}
	});
	view.dialog.addEventListener("close", () =>
	{
		commit_name(true);
	});

	const target_list = create_element("div", "vwp-target-list");
	const render_targets = () =>
	{
		const state = get_manager_state(manager);
		preset = state.presets.find((candidate) => candidate.id === preset_id);
		if (!preset)
		{
			return;
		}
		const resolution = resolve_preset(root_graph, preset);
		view.set_subtitle(`${preset.targets.length} target${preset.targets.length === 1 ? "" : "s"}`);
		target_list.replaceChildren();
		const entries = [...resolution.resolved, ...resolution.missing];
		if (entries.length === 0)
		{
			target_list.appendChild(create_element(
				"p",
				"vwp-empty-state",
				"Right-click a node or input and use Workflow Presets to add widgets.",
			));
			return;
		}

		const groups = new Map();
		for (const entry of entries)
		{
			const key = get_target_group_key(entry.target);
			let group = groups.get(key);
			if (!group)
			{
				group = {
					key,
					label: get_target_group_label(entry),
					entries: [],
				};
				groups.set(key, group);
			}
			group.entries.push(entry);
		}
		const sorted_groups = [...groups.values()].sort((left, right) =>
			left.label.localeCompare(right.label, undefined, { sensitivity: "base" }));

		for (const group of sorted_groups)
		{
			const section = create_element("section", "vwp-target-group");
			section.setAttribute("aria-label", group.label);
			const header = create_element("header", "vwp-target-group-header");
			const heading = create_element("div", "vwp-target-group-heading");
			heading.appendChild(create_element("strong", "vwp-target-group-name", group.label));
			heading.appendChild(create_element(
				"span",
				"vwp-target-group-count",
				`${group.entries.length} input${group.entries.length === 1 ? "" : "s"}`,
			));
			const group_actions = create_element("div", "vwp-target-actions");
			const group_node = group.entries.find((entry) => entry.node)?.node ?? null;
			if (group_node)
			{
				const open_button = create_button("", () =>
				{
					view.close();
					window.setTimeout(() =>
					{
						open_preset_editor({
							node: group_node,
							manager,
							preset_id,
						});
					}, 0);
				}, "vwp-icon-button");
				open_button.title = `Choose widgets for ${group.label}`;
				open_button.setAttribute("aria-label", `Choose widgets for ${group.label}`);
				open_button.appendChild(create_widgets_icon());
				group_actions.appendChild(open_button);
			}
			const remove_group_button = create_button("", () =>
			{
				commit_manager_state(manager, (next_state) =>
				{
					for (const entry of group.entries)
					{
						delete_target(next_state, preset_id, entry.target.id);
					}
				});
				render_targets();
			}, "vwp-icon-button");
			remove_group_button.title = `Remove all inputs from ${group.label}`;
			remove_group_button.setAttribute("aria-label", `Remove all inputs from ${group.label}`);
			remove_group_button.appendChild(create_trash_icon());
			group_actions.appendChild(remove_group_button);
			header.append(heading, group_actions);
			section.appendChild(header);

			const group_entries = group.entries.slice().sort((left, right) =>
				get_target_child_label(left).localeCompare(
					get_target_child_label(right),
					undefined,
					{ sensitivity: "base" },
				));
			for (const entry of group_entries)
			{
				const target = entry.target;
				const row = create_element("div", "vwp-target-row");
				const main = create_element("div", "vwp-target-main");
				const text = create_element("div", "vwp-target-text");
				text.appendChild(create_element(
					"strong",
					"vwp-target-name",
					get_target_child_label(entry),
				));

				const actions = create_element("div", "vwp-target-actions");
				if (entry.status !== "resolved")
				{
					row.classList.add("is-missing");
					text.appendChild(create_element(
						"span",
						"vwp-missing-label",
						missing_status_text(entry.status),
					));
					const repair_button = create_button("", () =>
					{
						view.close();
						start_repair(manager, preset_id, target.id);
					}, "vwp-icon-button");
					repair_button.title = `Repair ${get_target_child_label(entry)}`;
					repair_button.setAttribute("aria-label", repair_button.title);
					repair_button.appendChild(create_picker_icon());
					actions.appendChild(repair_button);
				}
				const remove_button = create_button("", () =>
				{
					commit_manager_state(manager, (next_state) =>
					{
						delete_target(next_state, preset_id, target.id);
					});
					render_targets();
				}, "vwp-icon-button");
				remove_button.title = `Remove ${get_target_child_label(entry)}`;
				remove_button.setAttribute("aria-label", remove_button.title);
				remove_button.appendChild(create_trash_icon());
				actions.appendChild(remove_button);
				main.append(text, actions);
				const editor = create_target_value_editor(target, entry, (next_value) =>
				{
					commit_manager_state(manager, (next_state) =>
					{
						set_target_value(next_state, preset_id, target.id, next_value);
					});
					// Rebuilding bool rows replaces the switch before its transition runs.
					if (typeof next_value !== "boolean")
					{
						window.setTimeout(render_targets, 0);
					}
				});
				row.append(main, editor);
				section.appendChild(row);
			}
			target_list.appendChild(section);
		}
	};
	const rules_section = create_element("details", "vwp-title-rules");
	rules_section.open = (preset.rules?.length ?? 0) > 0;
	const rules_summary = create_element("summary", "vwp-title-rules-summary");
	rules_summary.appendChild(create_element("strong", "vwp-title-rules-summary-label", "Batch Rules"));
	const rules_summary_count = create_element("span", "vwp-title-rules-summary-count", "");
	rules_summary.appendChild(rules_summary_count);
	const rules_body = create_element("div", "vwp-title-rules-body");
	rules_body.appendChild(create_element(
		"p",
		"vwp-title-rules-help",
		"Match nodes by title and optionally by input name. Wildcards use * and ?; regex is case-insensitive. Removing a rule keeps its existing inputs.",
	));
	const rules_list = create_element("div", "vwp-title-rules-list");
	const add_rule_row = create_element("div", "vwp-title-rule-add");
	const rule_input = document.createElement("input");
	rule_input.type = "text";
	rule_input.className = "vwp-input vwp-title-rule-input";
	rule_input.placeholder = "Node title, e.g. Inference*";
	rule_input.autocomplete = "off";
	rule_input.setAttribute("aria-label", "Node title pattern");
	const input_filter_input = document.createElement("input");
	input_filter_input.type = "text";
	input_filter_input.className = "vwp-input vwp-title-rule-input";
	input_filter_input.placeholder = "Input name (optional), e.g. width";
	input_filter_input.autocomplete = "off";
	input_filter_input.setAttribute("aria-label", "Input name filter");
	const rule_mode = document.createElement("select");
	rule_mode.className = "vwp-input vwp-title-rule-mode";
	rule_mode.setAttribute("aria-label", "Batch rule pattern mode");
	for (const [value, label] of [["wildcard", "Wildcard"], ["regex", "Regex"]])
	{
		const option = document.createElement("option");
		option.value = value;
		option.textContent = label;
		rule_mode.appendChild(option);
	}
	const add_matches_button = create_button("Add matches", () =>
	{
		const preview = update_add_rule_preview();
		if (!preview?.ok || preview.nodes.length === 0)
		{
			view.set_error(preview?.error || "No nodes match this rule.");
			return;
		}

		let result = null;
		commit_manager_state(manager, (next_state) =>
		{
			const rule = add_batch_rule(
				next_state,
				preset_id,
				rule_input.value,
				rule_mode.value,
				input_filter_input.value,
			);
			if (rule)
			{
				result = add_batch_rule_matches_to_preset(
					next_state,
					preset_id,
					rule.id,
					root_graph,
					[NODE_TYPE],
				);
			}
		});
		if (!result?.ok)
		{
			view.set_error(result?.error || "Could not apply this rule.");
			return;
		}
		view.set_error("");
		rule_input.value = "";
		input_filter_input.value = "";
		update_add_rule_preview();
		render_rules();
		render_targets();
	}, "vwp-button vwp-button-primary");
	const add_rule_preview = create_element("div", "vwp-title-rule-preview vwp-title-rule-result");
	add_rule_row.append(rule_input, input_filter_input, rule_mode, add_matches_button);
	rules_body.append(add_rule_row, add_rule_preview, rules_list);
	rules_section.append(rules_summary, rules_body);

	const render_rule_result = (element, preview, filtered_by_input) =>
	{
		element.replaceChildren();
		element.title = "";
		element.classList.toggle("is-error", !preview.ok);
		if (!preview.ok)
		{
			element.textContent = preview.error;
			return;
		}
		if (preview.matches.length === 0)
		{
			element.textContent = "No matching nodes or inputs.";
			return;
		}
		const count = create_element(
			"span",
			"vwp-title-rule-count",
			`${preview.nodes.length} node${preview.nodes.length === 1 ? "" : "s"} · ${preview.controls} input${preview.controls === 1 ? "" : "s"}`,
		);
		const chips = create_element("span", "vwp-title-rule-result-chips");
		const labels = [];
		for (const match of preview.matches)
		{
			const node_label = get_node_display_name(match.node);
			if (filtered_by_input)
			{
				for (const entry of match.entries)
				{
					labels.push(`${node_label} / ${entry.name}`);
				}
			}
			else
			{
				labels.push(node_label);
			}
		}
		for (const label of labels.slice(0, 6))
		{
			chips.appendChild(create_element("code", "vwp-title-rule-result-chip", label));
		}
		if (labels.length > 6)
		{
			chips.appendChild(create_element("span", "vwp-title-rule-result-more", `+${labels.length - 6} more`));
		}
		element.title = labels.join(", ");
		element.append(count, chips);
	};

	const update_add_rule_preview = () =>
	{
		const pattern = rule_input.value.trim();
		if (!pattern)
		{
			add_rule_preview.replaceChildren();
			add_rule_preview.title = "";
			add_rule_preview.classList.remove("is-error");
			add_matches_button.disabled = true;
			return null;
		}
		const preview = preview_batch_rule(
			root_graph,
			{
				input_pattern: input_filter_input.value,
				mode: rule_mode.value,
				pattern,
			},
			[NODE_TYPE],
		);
		render_rule_result(add_rule_preview, preview, Boolean(input_filter_input.value.trim()));
		add_matches_button.disabled = !preview.ok || preview.matches.length === 0;
		return preview;
	};

	const render_rules = () =>
	{
		const state = get_manager_state(manager);
		preset = state.presets.find((candidate) => candidate.id === preset_id);
		const rules = preset?.rules ?? [];
		rules_summary_count.textContent = `${rules.length} rule${rules.length === 1 ? "" : "s"}`;
		rules_list.replaceChildren();
		if (rules.length === 0)
		{
			rules_list.appendChild(create_element(
				"p",
				"vwp-title-rules-empty",
				"No saved rules yet. Add a rule below to batch-add matching inputs.",
			));
			return;
		}

		for (const rule of rules)
		{
			const preview = preview_batch_rule(root_graph, rule, [NODE_TYPE]);
			const row = create_element("div", "vwp-title-rule-row");
			const main = create_element("div", "vwp-title-rule-main");
			const heading = create_element("div", "vwp-title-rule-heading");
			heading.appendChild(create_element("code", "vwp-title-rule-pattern", rule.pattern));
			if (rule.input_pattern)
			{
				heading.appendChild(create_element("span", "vwp-title-rule-arrow", "→"));
				heading.appendChild(create_element("code", "vwp-title-rule-pattern", rule.input_pattern));
			}
			heading.appendChild(create_element(
				"span",
				"vwp-title-rule-mode-label",
				rule.mode === "regex" ? "Regex" : "Wildcard",
			));
			const preview_element = create_element("div", "vwp-title-rule-match vwp-title-rule-result");
			render_rule_result(preview_element, preview, Boolean(rule.input_pattern));
			main.append(heading, preview_element);

			const actions = create_element("div", "vwp-target-actions");
			const refresh_button = create_button("", () =>
			{
				let result = null;
				commit_manager_state(manager, (next_state) =>
				{
					result = add_batch_rule_matches_to_preset(
						next_state,
						preset_id,
						rule.id,
						root_graph,
						[NODE_TYPE],
					);
				});
				if (!result?.ok)
				{
					view.set_error(result?.error || "Could not apply this rule.");
					return;
				}
				view.set_error("");
				render_rules();
				render_targets();
			}, "vwp-icon-button");
			refresh_button.disabled = !preview.ok || preview.matches.length === 0;
			refresh_button.title = "Add or recapture matching inputs";
			refresh_button.setAttribute("aria-label", refresh_button.title);
			refresh_button.appendChild(create_refresh_icon());
			const remove_button = create_button("", () =>
			{
				commit_manager_state(manager, (next_state) =>
				{
					remove_batch_rule(next_state, preset_id, rule.id);
				});
				render_rules();
			}, "vwp-icon-button");
			remove_button.title = "Remove rule; matched inputs remain in the preset";
			remove_button.setAttribute("aria-label", "Remove batch rule");
			remove_button.appendChild(create_trash_icon());
			actions.append(refresh_button, remove_button);
			row.append(main, actions);
			rules_list.appendChild(row);
		}
	};

	rule_input.addEventListener("input", () =>
	{
		view.set_error("");
		update_add_rule_preview();
	});
	input_filter_input.addEventListener("input", () =>
	{
		view.set_error("");
		update_add_rule_preview();
	});
	rule_mode.addEventListener("change", () =>
	{
		view.set_error("");
		update_add_rule_preview();
	});
	rule_input.addEventListener("keydown", (event) =>
	{
		if (event.key === "Enter")
		{
			event.preventDefault();
			add_matches_button.click();
		}
	});
	input_filter_input.addEventListener("keydown", (event) =>
	{
		if (event.key === "Enter")
		{
			event.preventDefault();
			add_matches_button.click();
		}
	});

	view.body.append(rules_section, target_list);
	render_rules();
	render_targets();
	update_add_rule_preview();

	view.footer.append(
		create_button("Delete preset", async () =>
		{
			view.close();
			const confirmed = await app.extensionManager.dialog.confirm({
				title: "Delete preset",
				message: `Delete "${preset.name}" and its stored values?`,
				type: "delete",
			});
			if (!confirmed)
			{
				open_preset_edit_dialog(manager, preset_id);
				return;
			}
			commit_manager_state(manager, (next_state) =>
			{
				delete_preset(next_state, preset_id);
			});
			notify(`Deleted "${preset.name}".`, "info");
		}, "vwp-button vwp-button-danger vwp-footer-start"),
		create_button("Duplicate preset", () =>
		{
			let copy = null;
			commit_manager_state(manager, (next_state) =>
			{
				copy = duplicate_preset(next_state, preset_id);
			});
			view.close();
			if (copy)
			{
				open_preset_edit_dialog(manager, copy.id);
			}
		}, "vwp-button"),
		create_button("Recapture all", () =>
		{
			update_manager_preset(manager, preset_id);
			render_targets();
		}, "vwp-button vwp-button-primary"),
	);
	const recapture_button = view.footer.lastElementChild;
	recapture_button.title = "Sync this preset with the current widget values.";
	recapture_button.setAttribute("aria-label", "Recapture all preset values from current widgets");
}

function open_searchable_options({
	trigger,
	options,
	selected_value,
	on_select,
	search_placeholder = "Search",
	empty_text = "No matches",
	list_label = "Options",
})
{
	if (active_search_popover?.trigger === trigger)
	{
		close_active_search_popover();
		return;
	}
	close_active_search_popover();
	if (options.length === 0)
	{
		return;
	}

	const popover = create_element("div", "vwp-combo-popover");
	popover.setAttribute("popover", "manual");
	popover.setAttribute("role", "dialog");
	const search_row = create_element("label", "vwp-combo-search-row");
	const search_input = document.createElement("input");
	search_input.type = "search";
	search_input.className = "vwp-combo-search";
	search_input.placeholder = search_placeholder;
	search_input.setAttribute("aria-label", search_placeholder);
	search_input.autocomplete = "off";
	search_row.appendChild(search_input);
	const option_list = create_element("div", "vwp-combo-list");
	search_popover_counter += 1;
	option_list.id = `vwp-searchable-options-${search_popover_counter}`;
	option_list.setAttribute("role", "listbox");
	option_list.setAttribute("aria-label", list_label);
	popover.append(search_row, option_list);

	let filtered_options = options.slice();
	let highlighted_index = Math.max(
		0,
		filtered_options.findIndex((option) => option.value === selected_value),
	);
	let closed = false;

	const select_option = (option) =>
	{
		if (option.disabled || on_select(option.value) === false)
		{
			return;
		}
		close();
	};

	const render_options = () =>
	{
		option_list.replaceChildren();
		if (filtered_options.length === 0)
		{
			option_list.appendChild(create_element("div", "vwp-combo-empty", empty_text));
			return;
		}
		highlighted_index = Math.max(0, Math.min(highlighted_index, filtered_options.length - 1));
		for (let index = 0; index < filtered_options.length; index += 1)
		{
			const item = filtered_options[index];
			const option = create_button(item.label, () => select_option(item), "vwp-combo-option");
			option.disabled = Boolean(item.disabled);
			option.setAttribute("role", "option");
			option.setAttribute("aria-selected", item.value === selected_value ? "true" : "false");
			option.classList.toggle("is-selected", item.value === selected_value);
			option.classList.toggle("is-highlighted", index === highlighted_index);
			option_list.appendChild(option);
		}
	};

	const on_outside_pointer_down = (event) =>
	{
		if (!popover.contains(event.target) && event.target !== trigger)
		{
			close();
		}
	};
	const position_popover = () =>
	{
		if (!trigger.isConnected)
		{
			close();
			return;
		}
		const trigger_rect = trigger.getBoundingClientRect();
		const width = Math.max(trigger_rect.width, 220);
		const left = Math.max(8, Math.min(trigger_rect.left, window.innerWidth - width - 8));
		const estimated_height = Math.min(330, 46 + options.length * 34);
		const space_below = window.innerHeight - trigger_rect.bottom - 8;
		const top = space_below >= Math.min(estimated_height, 160)
			? trigger_rect.bottom + 4
			: Math.max(8, trigger_rect.top - Math.min(estimated_height, 330) - 4);
		popover.style.width = `${width}px`;
		popover.style.left = `${left}px`;
		popover.style.top = `${top}px`;
	};
	const on_viewport_change = (event) =>
	{
		if (event?.type === "scroll" && popover.contains(event.target))
		{
			return;
		}
		position_popover();
	};

	const close = () =>
	{
		if (closed)
		{
			return;
		}
		closed = true;
		if (popover.isConnected && popover.matches(":popover-open"))
		{
			popover.hidePopover();
		}
		popover.remove();
		document.removeEventListener("pointerdown", on_outside_pointer_down, true);
		window.removeEventListener("resize", on_viewport_change);
		window.removeEventListener("scroll", on_viewport_change, true);
		if (trigger.isConnected)
		{
			trigger.setAttribute("aria-expanded", "false");
		}
		if (active_search_popover?.popover === popover)
		{
			active_search_popover = null;
		}
	};

	search_input.addEventListener("input", () =>
	{
		const query = search_input.value.trim().toLocaleLowerCase();
		filtered_options = query
			? options.filter((option) => option.label.toLocaleLowerCase().includes(query))
			: options.slice();
		highlighted_index = 0;
		render_options();
	});
	search_input.addEventListener("keydown", (event) =>
	{
		event.stopPropagation();
		if (event.key === "ArrowDown" && filtered_options.length > 0)
		{
			event.preventDefault();
			highlighted_index = (highlighted_index + 1) % filtered_options.length;
			render_options();
		}
		else if (event.key === "ArrowUp" && filtered_options.length > 0)
		{
			event.preventDefault();
			highlighted_index = (highlighted_index - 1 + filtered_options.length) % filtered_options.length;
			render_options();
		}
		else if (event.key === "Enter" && filtered_options[highlighted_index])
		{
			event.preventDefault();
			select_option(filtered_options[highlighted_index]);
		}
		else if (event.key === "Escape")
		{
			event.preventDefault();
			close();
			trigger.focus();
		}
	});
	popover.addEventListener("pointerdown", (event) => event.stopPropagation());
	popover.addEventListener("keydown", (event) => event.stopPropagation());

	const mount = trigger.closest("dialog") ?? document.body;
	mount.appendChild(popover);
	popover.showPopover();
	position_popover();
	trigger.setAttribute("aria-expanded", "true");
	trigger.setAttribute("aria-controls", option_list.id);
	document.addEventListener("pointerdown", on_outside_pointer_down, true);
	window.addEventListener("resize", on_viewport_change);
	window.addEventListener("scroll", on_viewport_change, true);
	render_options();
	active_search_popover = { trigger, popover, close };
	search_input.focus();
	search_input.select();
}

function open_preset_combo(trigger, manager, presets, selected_preset)
{
	const sorted_presets = presets
		.slice()
		.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
	open_searchable_options({
		trigger,
		options: sorted_presets.map((preset) => ({
			value: preset.id,
			label: preset.name,
		})),
		selected_value: selected_preset?.id,
		on_select: (preset_id) =>
		{
			set_selected_preset(manager, preset_id);
			return true;
		},
		search_placeholder: "Search presets",
		empty_text: "No matching presets",
		list_label: "Workflow presets",
	});
}

function render_manager_node(node)
{
	const container = node._virtualWorkflowPresetsContainer;
	if (!container)
	{
		return;
	}
	const state = get_manager_state(node);
	const preset = get_selected_preset(state);
	const ordered_presets = state.presets
		.slice()
		.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
	close_active_search_popover();
	container.replaceChildren();

	const top_row = create_element("div", "vwp-node-row");
	const combo = create_element("div", "vwp-combo");
	const combo_trigger = create_button(
		preset?.name ?? "No presets",
		() => open_preset_combo(combo_trigger, node, ordered_presets, preset),
		"vwp-combo-trigger",
	);
	combo_trigger.disabled = !preset;
	combo_trigger.setAttribute("role", "combobox");
	combo_trigger.setAttribute("aria-haspopup", "listbox");
	combo_trigger.setAttribute("aria-expanded", "false");
	combo_trigger.setAttribute("aria-label", "Workflow preset");
	combo_trigger.appendChild(create_element("span", "vwp-combo-chevron"));
	combo_trigger.addEventListener("keydown", (event) =>
	{
		if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")
		{
			event.preventDefault();
			open_preset_combo(combo_trigger, node, ordered_presets, preset);
		}
	});
	combo.appendChild(combo_trigger);
	top_row.appendChild(combo);

	const action_row = create_element("div", "vwp-node-row vwp-node-actions");
	const details_button = create_button(
		"Edit",
		() => preset && open_preset_edit_dialog(node, preset.id),
		"vwp-button",
	);
	const apply_button = create_button(
		"Apply",
		() => preset && apply_manager_preset(node, preset.id),
		"vwp-button vwp-button-primary",
	);
	action_row.append(
		create_button("New", () =>
		{
			open_new_preset_dialog(node);
		}, "vwp-button"),
		details_button,
		apply_button,
	);
	details_button.disabled = !preset;
	apply_button.disabled = !preset;
	container.append(top_row, action_row);
}

function register_manager_node()
{
	const lite_graph = globalThis.LiteGraph;
	const lgraph_node = globalThis.LGraphNode;
	if (!lite_graph || !lgraph_node)
	{
		console.error(`[${EXTENSION_NAME}] LiteGraph is not available.`);
		return;
	}
	if (lite_graph.registered_node_types?.[NODE_TYPE])
	{
		return;
	}

	class VirtualWorkflowPresetsNode extends lgraph_node
	{
		static title = NODE_TITLE;
		static category = NODE_CATEGORY;

		constructor(title = NODE_TITLE)
		{
			super(title);
			this.isVirtualNode = true;
			this.serialize_widgets = false;
			this.size = [330, 118];
			this.properties = {
				[PRESET_STATE_KEY]: create_preset_state(),
			};

			const container = create_element("div", "vwp-node-manager");
			container.addEventListener("pointerdown", (event) => event.stopPropagation());
			container.addEventListener("keydown", (event) => event.stopPropagation());
			this._virtualWorkflowPresetsContainer = container;
			this.addDOMWidget("workflow_presets", "WorkflowPresets", container, {
				serialize: false,
				hideOnZoom: false,
				getMinHeight: () => NODE_VIEW_HEIGHT,
				getMaxHeight: () => NODE_VIEW_HEIGHT,
				getHeight: () => NODE_VIEW_HEIGHT,
			});
			render_manager_node(this);
		}

		onConfigure(info)
		{
			const result = super.onConfigure?.(info);
			this.properties ??= {};
			this.properties[PRESET_STATE_KEY] = normalize_preset_state(this.properties[PRESET_STATE_KEY]);
			this._virtualWorkflowPresetsRender?.();
			return result;
		}

		onAdded()
		{
			this._virtualWorkflowPresetsRender?.();
		}

		onRemoved()
		{
			close_active_search_popover();
			if (repair_request?.manager === this)
			{
				clear_repair_request();
			}
		}
	}

	VirtualWorkflowPresetsNode.prototype._virtualWorkflowPresetsRender = function ()
	{
		render_manager_node(this);
	};

	lite_graph.registerNodeType(NODE_TYPE, VirtualWorkflowPresetsNode);
	VirtualWorkflowPresetsNode.category = NODE_CATEGORY;
	VirtualWorkflowPresetsNode.description = NODE_DESCRIPTION;
}

function get_selected_context_nodes(node)
{
	const selected_items = app.canvas?.selectedItems;
	if (!selected_items || typeof selected_items[Symbol.iterator] !== "function")
	{
		return [node];
	}
	const selected_nodes = [];
	for (const item of selected_items)
	{
		if (!(item instanceof globalThis.LGraphNode) || item.type === NODE_TYPE || selected_nodes.includes(item))
		{
			continue;
		}
		selected_nodes.push(item);
	}
	return selected_nodes.includes(node) ? selected_nodes : [node];
}

function add_context_menu_options(node, options, initial_entry = null)
{
	if (!Array.isArray(options) || node?.type === NODE_TYPE)
	{
		return;
	}
	const root_graph = get_root_graph(node.graph);
	if (!root_graph)
	{
		return;
	}

	if (repair_request?.manager && repair_request.preset.targets.some((target) => target.id === repair_request.target.id))
	{
		options.push({
			content: `Repair "${repair_request.preset.name} / ${repair_request.target.node_label || repair_request.target.widget_name}"…`,
			callback: () => open_repair_picker(node, initial_entry),
		});
	}

	const editor_nodes = initial_entry ? [node] : get_selected_context_nodes(node);
	options.push({
		content: "▤ Workflow Presets",
		callback: () => open_preset_editor({ node, nodes: editor_nodes, initial_entry }),
	});
}

function get_slot_widget_entry(node, slot_info)
{
	const slot = slot_info?.input ?? slot_info?.output;
	if (!slot)
	{
		return null;
	}
	const entries = get_targetable_widgets(node);
	const widget_name = slot.widget?.name;
	if (widget_name)
	{
		const direct = entries.find((entry) => entry.name === widget_name || entry.widget.name === widget_name);
		if (direct)
		{
			return direct;
		}
	}
	for (const candidate_name of [slot.name, slot.localized_name, slot.label])
	{
		if (typeof candidate_name !== "string" || !candidate_name)
		{
			continue;
		}
		const match = entries.find((entry) =>
			entry.name === candidate_name || entry.name.endsWith(`.${candidate_name}`));
		if (match)
		{
			return match;
		}
	}
	return null;
}

function install_slot_context_menu_hooks(node)
{
	if (!node)
	{
		return;
	}
	if (typeof node.getExtraSlotMenuOptions !== "function" || !node.getExtraSlotMenuOptions.__virtualWorkflowPresetsWrapped)
	{
		const original_get_slot_options = node.getExtraSlotMenuOptions;
		const wrapped = function (slot_info)
		{
			let result;
			try
			{
				result = original_get_slot_options?.apply(this, arguments);
			}
			catch (error)
			{
				console.error(`[${EXTENSION_NAME}] Failed to read slot menu options.`, error);
			}
			const options = [];
			try
			{
				add_context_menu_options(this, options, get_slot_widget_entry(this, slot_info));
			}
			catch (error)
			{
				console.error(`[${EXTENSION_NAME}] Failed to add slot menu options.`, error);
			}
			return [...(Array.isArray(result) ? result : []), ...options];
		};
		wrapped.__virtualWorkflowPresetsWrapped = true;
		node.getExtraSlotMenuOptions = wrapped;
	}
}

function install_slot_context_menu_hook(node_type)
{
	install_slot_context_menu_hooks(node_type?.prototype);
}

function install_graph_slot_context_menu_hooks(root_graph)
{
	for (const { graph } of collect_graphs(root_graph).values())
	{
		for (const node of graph?.nodes ?? graph?._nodes ?? [])
		{
			install_slot_context_menu_hooks(node);
		}
	}
}

add_styles();

app.registerExtension({
	name: EXTENSION_NAME,

	registerCustomNodes()
	{
		register_manager_node();
	},

	beforeRegisterVueAppNodeDefs(node_defs)
	{
		const node_def = node_defs.find((entry) => entry.name === NODE_TYPE);
		if (!node_def)
		{
			return;
		}
		node_def.display_name = NODE_TITLE;
		node_def.category = NODE_CATEGORY;
		node_def.description = NODE_DESCRIPTION;
		node_def.python_module = "custom_nodes.ComfyUI-WorkflowParameterPresets";
		node_def.search_aliases = ["Workflow Parameter Presets", "VirtualWorkflowPresets"];
	},

	beforeRegisterNodeDef(node_type)
	{
		install_slot_context_menu_hook(node_type);
	},

	nodeCreated(node)
	{
		install_slot_context_menu_hooks(node);
	},

	loadedGraphNode(node)
	{
		install_slot_context_menu_hooks(node);
	},

	getNodeMenuItems(node)
	{
		if (node?.type === NODE_TYPE)
		{
			return [];
		}
		const options = [];
		try
		{
			add_context_menu_options(node, options);
		}
		catch (error)
		{
			console.error(`[${EXTENSION_NAME}] Failed to add node menu options.`, error);
		}
		return options;
	},

	setup()
	{
		register_manager_node();
		for (const node_type of Object.values(globalThis.LiteGraph?.registered_node_types ?? {}))
		{
			install_slot_context_menu_hook(node_type);
		}
	},

	afterConfigureGraph()
	{
		clear_repair_request();
		install_graph_slot_context_menu_hooks(app.graph);
		refresh_manager_views();
	},
});
