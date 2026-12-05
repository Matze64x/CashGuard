<!--
	Income (up) and expenses (down) per month for what the filter selects, apart from its period, in
	light colors, with the month's net as a narrow solid bar in front and the running balance of all
	transactions as a line on top (both can be switched off). The current month also shows, dashed,
	where it's heading: what it has so far plus what usually comes in the rest of a month. Or, "by category": the expenses (or
	income) of the largest categories stacked per month, clicking one filters by it. The filter's
	period is highlighted; clicking a month sets it (Shift+click extends it). Made for the mouse and touch: the same period
	can be set with the keyboard in the filter dialog. Shows the last 24 months (12 on phones) at
	first; the wheel, pinching or the slider zoom.
-->
<script lang="ts">
	import { Segmented, touchFirst } from 'keel/ui';
	import { untrack } from 'svelte';
	import {
		chartPeriod,
		monthlyByCategory,
		monthlyTotals,
		monthOf,
		monthsBetween,
		ofSide,
		projection,
		projectionBasis,
		totalsByCategory,
		type Cents,
		type CivilDate,
		type Id,
		type Side,
		type Transaction,
		categorySides,
		sideOf,
		onSide,
		counted,
	} from '../../core';
	import { categoryColor, categoryLabel, describePeriod, formatDate, formatEuro, formatMonth, plural } from '../display';
	import { clock } from '../clock.svelte';
	import { filter } from '../filter.svelte';
	import type { Workspace } from '../workspace.svelte';
	import { niceScale } from './scale';

	let {
		workspace,
		matching,
		side,
	}: {
		workspace: Workspace;
		/** What the filter selects apart from its period (the chart shows all months for context) */
		matching: readonly Transaction[];
		side: Side;
	} = $props();

	let view = $state<'totals' | 'categories'>('totals');
	const VIEWS = [
		{ value: 'totals', label: 'Income & expenses' },
		{ value: 'categories', label: 'By category' },
	] as const;
	/** How many categories get their own color; the rest are "Other" */
	const TOP_CATEGORIES = 8;

	const all = $derived(counted(workspace.data.transactions));
	const range = $derived(chartPeriod(all, clock.today));
	const months = $derived(range.period ? monthsBetween(range.period.from, range.period.to) : []);

	// (the balance line is the real one: booked amounts; income and expenses are counted, with their sides)
	const totals = $derived(monthlyTotals(matching, workspace.data.transactions, months, categorySides(all)));

	/** The current month, if it's in the chart and not over: its index and how to project it */
	const current = $derived.by(() => {
		const index = months.indexOf(monthOf(clock.today).from);
		const basis = projectionBasis(monthOf(clock.today), clock.today, range.oldest);
		return index >= 0 && basis !== null ? { index, basis } : null;
	});
	/** The current month's totals projected to its end, as far as there is something to project */
	const estimate = $derived.by(() => {
		const t = current && totals[current.index];
		if (!current || !t) return null;
		const project = projection(current.basis, matching, (t) => sideOf(t, categorySides(all)));
		const income = project('income', t.income);
		const expenses = project('expense', t.expenses);
		// (nothing more expected: nothing to show)
		return income === null || expenses === null || (income === t.income && expenses === t.expenses) ? null : { index: current.index, income, expenses };
	});

	// by category: the side's transactions of the largest categories, as positive amounts
	const stacks = $derived.by(() => {
		if (view !== 'categories') return null;
		const sided = ofSide(matching, side, categorySides(counted(workspace.data.transactions)));
		const all = totalsByCategory(sided);
		const top = all.slice(0, TOP_CATEGORIES).map((s) => s.key);
		const { byCategory, other } = monthlyByCategory(sided, months, top);
		const names = new Map(workspace.data.categories.map((c) => [c.id, c]));
		return {
			/** Whether there are more categories than shown on their own */
			more: all.length > TOP_CATEGORIES,
			series: top.map((id) => ({
				id,
				name: categoryLabel(id, names.get(id)),
				color: categoryColor(names.get(id)),
				// (a month whose refunds outweigh its spending shows as nothing)
				values: byCategory.get(id)!.map((v) => Math.max(0, onSide(v, side))),
			})),
			other: other.map((v) => Math.max(0, onSide(v, side))),
			/** The side's total of the current month projected to its end */
			estimate: (() => {
				if (!estimate) return null;
				const key = side === 'expense' ? 'expenses' : 'income';
				const sum = Math.abs(totals[estimate.index]![key]);
				const value = Math.abs(estimate[key]);
				return value === sum ? null : { index: estimate.index, sum, value };
			})(),
		};
	});
	const labels = $derived(months.map((month) => formatMonth(month, { year: '2-digit' })));


	// the highlighted months: the filter's period, as far as it overlaps the chart
	const selection = $derived.by(() => {
		const { from, to } = filter.current;
		const first = months[0];
		const last = months.at(-1);
		if (!first || !last || (from === null && to === null)) return null;
		if ((from && from > monthOf(last).to) || (to && to < first)) return null;
		return {
			start: from && from > first ? months.indexOf(monthOf(from).from) : 0,
			end: to && to < last ? months.indexOf(monthOf(to).from) : months.length - 1,
		};
	});

	/** Selects a month; `extend`: grows the selected period up to it instead */
	function select(index: number, extend: boolean) {
		const i = Math.max(0, Math.min(months.length - 1, index));
		const [start, end] = extend && selection ? [Math.min(selection.start, i), Math.max(selection.end, i)] : [i, i];
		filter.set({ from: months[start]!, to: monthOf(months[end]!).to });
	}

	let showNet = $state(true);
	let showBalance = $state(true);

	/** The shown months (indices); null: the last 24 (12 on phones) */
	let zoom = $state<{ start: number; end: number } | null>(null);
	const initialMonths = matchMedia('(max-width: 40rem)').matches ? 12 : 24;
	const shown = $derived.by(() => {
		const last = months.length - 1;
		if (!zoom) return { start: Math.max(0, last - initialMonths + 1), end: last };
		const start = Math.max(0, Math.min(zoom.start, last));
		return { start, end: Math.max(start, Math.min(zoom.end, last)) };
	});

	// a period chosen elsewhere (e.g. a preset) that isn't in view: move the view there, keeping its
	// width (only on selection changes, so panning and zooming away stay possible)
	$effect(() => {
		if (!selection) return;
		const { start, end } = untrack(() => shown);
		if (selection.end < start || selection.start > end) {
			const width = end - start;
			const from = Math.max(0, Math.min(months.length - 1 - width, selection.end - width));
			zoom = { start: from, end: from + width };
		}
	});

	const euros = (cents: number) => cents / 100; // display only
	const axisEuros = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });

	// ---- drawing (own SVG, in pixels of the box: text stays sharp and labels thin out when narrow)

	let width = $state(0);
	const HEIGHT = 320;
	const TOP = 16;
	/** The x axis (the months' labels below it, then the zoom slider) */
	const AXIS = HEIGHT - 56;
	const SLIDER = { y: HEIGHT - 28, height: 20 };
	/** Roughly how wide a label is, for the margins */
	const textWidth = (text: string) => text.length * 7;

	/** What's drawn per month, in euros */
	interface Column {
		/** From the bottom up: [value, the stack's start] (bars from 0) */
		up: { kind: 'income' | 'category' | 'other' | 'projected'; from: number; to: number; color: string; id?: Id }[];
		down: { kind: 'expense' | 'projected'; from: number; to: number; color: string }[];
		net: number | null;
		balance: number | null;
	}

	const columns = $derived.by((): Column[] =>
		months.map((_, i) => {
			if (stacks) {
				const up: Column['up'] = [];
				let sum = 0;
				for (const s of stacks.series) {
					const v = euros(s.values[i]!);
					if (v > 0) up.push({ kind: 'category', from: sum, to: (sum += v), color: s.color, id: s.id });
				}
				const other = euros(stacks.other[i]!);
				if (other > 0) up.push({ kind: 'other', from: sum, to: (sum += other), color: 'var(--border)' });
				if (stacks.estimate?.index === i) up.push({ kind: 'projected', from: sum, to: sum + euros(stacks.estimate.value - stacks.estimate.sum), color: 'var(--muted)' });
				return { up, down: [], net: null, balance: null };
			}
			const t = totals[i]!;
			const income = euros(t.income);
			const expenses = euros(t.expenses);
			const up: Column['up'] = income > 0 ? [{ kind: 'income', from: 0, to: income, color: 'var(--positive)' }] : [];
			const down: Column['down'] = expenses < 0 ? [{ kind: 'expense', from: 0, to: expenses, color: 'var(--negative)' }] : [];
			// what the current month is heading for, beyond what it has so far
			if (estimate?.index === i) {
				if (estimate.income !== t.income) up.push({ kind: 'projected', from: income, to: euros(estimate.income), color: 'var(--positive)' });
				if (estimate.expenses !== t.expenses) down.push({ kind: 'projected', from: expenses, to: euros(estimate.expenses), color: 'var(--negative)' });
			}
			return { up, down, net: showNet ? income + expenses : null, balance: showBalance ? euros(t.balance) : null };
		}),
	);

	const visible = $derived(columns.slice(shown.start, shown.end + 1));
	const valueScale = $derived(niceScale(visible.flatMap((c) => [...c.up.map((b) => b.to), ...c.down.map((b) => b.to), c.net ?? 0])));
	const balanceScale = $derived(!stacks && showBalance ? niceScale(visible.map((c) => c.balance ?? 0)) : null);
	const left = $derived(8 + Math.max(...valueScale.ticks.map((t) => textWidth(axisEuros.format(t)))));
	const right = $derived(8 + (balanceScale ? 8 + Math.max(...balanceScale.ticks.map((t) => textWidth(axisEuros.format(t)))) : 0));
	const plotWidth = $derived(Math.max(1, width - left - right));
	const count = $derived(shown.end - shown.start + 1);
	const band = $derived(plotWidth / count);
	/** The left edge of a month's column (an index into `months`) */
	const columnX = (i: number) => left + (i - shown.start) * band;
	const y = (v: number) => TOP + ((valueScale.max - v) / (valueScale.max - valueScale.min)) * (AXIS - TOP);
	const balanceY = (v: number) => (balanceScale ? TOP + ((balanceScale.max - v) / (balanceScale.max - balanceScale.min)) * (AXIS - TOP) : 0);
	const barWidth = $derived(Math.max(1, band * 0.6));
	const netWidth = $derived(Math.max(3, band * 0.3));
	/** Every how many months a label fits (counted back from the last shown, so it's labeled) */
	const labelEvery = $derived(Math.max(1, Math.ceil(46 / band)));
	const balanceLine = $derived(
		visible
			.map((c, k) => (c.balance === null ? null : `${columnX(shown.start + k) + band / 2},${balanceY(c.balance)}`))
			.filter((p) => p !== null)
			.join(' '),
	);

	// the zoom slider: all months, the shown ones marked
	const sliderX = (index: number) => left + (index / Math.max(1, months.length)) * plotWidth;
	const activity = $derived.by(() => {
		const sizes = totals.map((t) => t.income - t.expenses);
		const top = Math.max(1, ...sizes);
		const step = plotWidth / Math.max(1, months.length);
		const points = sizes.map((v, i) => `${left + (i + 0.5) * step},${SLIDER.y + SLIDER.height - (v / top) * (SLIDER.height - 2)}`);
		return points.length ? `M${left},${SLIDER.y + SLIDER.height} L${points.join(' L')} L${left + plotWidth},${SLIDER.y + SLIDER.height} Z` : '';
	});

	// ---- zooming, panning, choosing months, the tooltip (pointer events: mouse, touch and pen alike)

	/** At least two months shown */
	function setShown(start: number, end: number) {
		const last = months.length - 1;
		const span = Math.min(last, Math.max(1, end - start));
		const from = Math.max(0, Math.min(last - span, start));
		zoom = { start: from, end: from + span };
	}

	/** Zooms by `factor` (above 1: more months) around the point `fraction` of the way across */
	function zoomBy(factor: number, fraction: number) {
		const span = count;
		let next = Math.round(span * factor);
		if (next === span) next += factor > 1 ? 1 : -1;
		next = Math.max(2, Math.min(months.length, next));
		const start = Math.round(shown.start + fraction * (span - next));
		setShown(start, start + next - 1);
	}

	/** The month (index into `months`) under an x position in the box, or null outside the plot */
	function monthAt(x: number): number | null {
		if (x < left || x > left + plotWidth) return null;
		return Math.max(shown.start, Math.min(shown.end, shown.start + Math.floor((x - left) / band)));
	}

	let svg = $state<SVGSVGElement>();
	let hovered = $state<{ index: number; x: number; y: number } | null>(null);
	let tooltipWidth = $state(0);
	let tooltipHeight = $state(0);

	const point = (event: PointerEvent | WheelEvent) => {
		const box = svg!.getBoundingClientRect();
		return { x: event.clientX - box.left, y: event.clientY - box.top };
	};

	/** The pointers down on the plot (two: pinching) and how the gesture started */
	const pointers = new Map<number, { x: number; y: number }>();
	let gesture: { kind: 'tap' | 'pan'; x: number; start: number; end: number } | { kind: 'pinch'; distance: number; center: number; start: number; end: number } | { kind: 'slider'; part: 'start' | 'end' | 'move'; x: number; start: number; end: number } | null = null;

	function pinchOf() {
		const [a, b] = [...pointers.values()];
		return { distance: Math.max(1, Math.abs(a!.x - b!.x)), center: (a!.x + b!.x) / 2 };
	}

	function onpointerdown(event: PointerEvent) {
		if (event.button !== 0 || months.length === 0) return;
		const p = point(event);
		// (keeps the drag when the pointer leaves the chart; synthetic events have no pointer to capture)
		try {
			svg!.setPointerCapture(event.pointerId);
		} catch {
			// dragging still works while over the chart
		}
		pointers.set(event.pointerId, p);
		const { start, end } = shown;
		if (pointers.size === 2) {
			gesture = { kind: 'pinch', ...pinchOf(), start, end };
			hovered = null;
			return;
		}
		if (p.y >= SLIDER.y - 4) {
			const a = sliderX(start);
			const b = sliderX(end + 1);
			// (the marked part between the handles moves them both; when it's narrow, its middle still does)
			const edge = Math.min(10, (b - a) / 4);
			const part = p.x > a + edge && p.x < b - edge ? 'move' : Math.abs(p.x - a) <= 12 && Math.abs(p.x - a) <= Math.abs(p.x - b) ? 'start' : Math.abs(p.x - b) <= 12 ? 'end' : null;
			if (part) gesture = { kind: 'slider', part, x: p.x, start, end };
			else {
				// beside the marked months: move them there
				const center = Math.round(((p.x - left) / plotWidth) * months.length);
				const span = end - start;
				setShown(center - Math.round(span / 2), center - Math.round(span / 2) + span);
				gesture = null;
			}
			return;
		}
		gesture = { kind: 'tap', x: p.x, start, end };
	}

	function onpointermove(event: PointerEvent) {
		const p = point(event);
		if (!pointers.has(event.pointerId)) {
			// a mouse hovering: the month's numbers
			if (event.pointerType === 'mouse') showTooltip(p);
			return;
		}
		pointers.set(event.pointerId, p);
		if (!gesture) return;
		if (gesture.kind === 'pinch' && pointers.size === 2) {
			const now = pinchOf();
			const span = gesture.end - gesture.start + 1;
			const next = Math.max(2, Math.min(months.length, Math.round((span * gesture.distance) / now.distance)));
			const fraction = Math.max(0, Math.min(1, (gesture.center - left) / plotWidth));
			const anchor = gesture.start + fraction * span;
			const start = Math.round(anchor - ((now.center - left) / plotWidth) * next);
			setShown(start, start + next - 1);
		} else if (gesture.kind === 'slider') {
			const moved = Math.round(((p.x - gesture.x) / plotWidth) * months.length);
			if (gesture.part === 'move') setShown(gesture.start + moved, gesture.end + moved);
			else if (gesture.part === 'start') setShown(Math.min(gesture.start + moved, gesture.end - 1), gesture.end);
			else setShown(gesture.start, Math.max(gesture.end + moved, gesture.start + 1));
		} else if (gesture.kind === 'tap' || gesture.kind === 'pan') {
			// dragging sideways moves through the months
			if (gesture.kind === 'tap' && Math.abs(p.x - gesture.x) < 6) return;
			const moved = Math.round((gesture.x - p.x) / band);
			gesture = { ...gesture, kind: 'pan' };
			hovered = null;
			setShown(gesture.start + moved, gesture.end + moved);
		}
	}

	function onpointerup(event: PointerEvent) {
		if (!pointers.delete(event.pointerId)) return;
		const ended = gesture;
		if (pointers.size > 0) {
			// one finger of a pinch lifted: the other doesn't start a new gesture
			gesture = null;
			return;
		}
		gesture = null;
		if (event.type !== 'pointerup' || ended?.kind !== 'tap') return;
		const p = point(event);
		const index = monthAt(p.x);
		if (index === null || p.y > AXIS) return;
		// by category, a click on a category's bar shows only it; elsewhere it chooses the month
		const segment = stacks ? columns[index]!.up.find((b) => b.kind === 'category' && p.y <= y(b.from) && p.y >= y(b.to)) : undefined;
		if (segment?.id !== undefined) filter.set({ categories: [segment.id] });
		else select(index, event.shiftKey);
		// (on touch screens the tap shows the month's numbers too)
		if (event.pointerType !== 'mouse') showTooltip(p);
	}

	function showTooltip(p: { x: number; y: number }) {
		const index = p.y <= AXIS ? monthAt(p.x) : null;
		hovered = index === null ? null : { index, ...p };
	}

	// the wheel zooms (not passive: it keeps the page from scrolling meanwhile)
	$effect(() => {
		const element = svg;
		if (!element) return;
		const wheel = (event: WheelEvent) => {
			const p = point(event);
			if (monthAt(p.x) === null || p.y > AXIS || event.deltaY === 0) return;
			event.preventDefault();
			zoomBy(event.deltaY > 0 ? 1.2 : 1 / 1.2, (p.x - left) / plotWidth);
		};
		element.addEventListener('wheel', wheel, { passive: false });
		return () => element.removeEventListener('wheel', wheel);
	});

	// a tap elsewhere hides the tooltip a tap showed
	$effect(() => {
		if (!hovered || !svg) return;
		const element = svg;
		const away = (event: PointerEvent) => {
			if (!element.contains(event.target as Node)) hovered = null;
		};
		window.addEventListener('pointerdown', away);
		return () => window.removeEventListener('pointerdown', away);
	});

	const tooltip = $derived.by(() => {
		if (!hovered) return null;
		const t = totals[hovered.index];
		if (!t) return null;
		const center = columnX(hovered.index) + band / 2;
		// beside the month, flipped where it wouldn't fit
		const x = center + band / 2 + 8 + tooltipWidth <= width ? center + band / 2 + 8 : Math.max(0, center - band / 2 - 8 - tooltipWidth);
		const top = Math.max(0, Math.min(HEIGHT - tooltipHeight, hovered.y - tooltipHeight / 2));
		return { x, top, html: stacks ? categoryTooltip(t.month, hovered.index) : tooltipHtml(t.month, t.income, t.expenses, t.balance, hovered.index) };
	});

	const tooltipRow = (label: string, value: number, color?: string) =>
		`<div style="display:flex;justify-content:space-between;gap:1rem"><span>${color ? `<span style="display:inline-block;width:0.6rem;height:0.6rem;border-radius:50%;margin-right:0.35rem;background:${color}"></span>` : ''}${escapeHtml(label)}</span><b>${formatEuro(value as Cents)}</b></div>`;
	const tooltipTitle = (month: CivilDate) => `<div style="font-weight:600;margin-bottom:0.25rem">${describePeriod(month, monthOf(month).to)}</div>`;

	/** The month's end projected (see `estimate`) under a heading, for the tooltip */
	const tooltipEstimate = (rows: string) =>
		`<div style="margin-top:0.4rem;padding-top:0.3rem;border-top:1px dashed var(--border);color:var(--muted)">Expected by the month's end</div>${rows}`;

	function tooltipHtml(month: CivilDate, income: number, expenses: number, balance: number, i: number): string {
		const rest =
			estimate?.index === i
				? tooltipEstimate(`${tooltipRow('Income', estimate.income)}${tooltipRow('Expenses', estimate.expenses)}${tooltipRow('Net', estimate.income + estimate.expenses)}`)
				: '';
		return `${tooltipTitle(month)}${tooltipRow('Income', income)}${tooltipRow('Expenses', expenses)}${tooltipRow('Net', income + expenses)}${tooltipRow('Balance', balance)}${rest}`;
	}

	/** The month's categories, largest first (without the empty ones) */
	function categoryTooltip(month: CivilDate, i: number): string {
		if (!stacks) return '';
		const rows = [...stacks.series.map((s) => ({ name: s.name, color: s.color, value: s.values[i]! })), { name: 'Other', color: 'var(--border)', value: stacks.other[i]! }]
			.filter((r) => r.value !== 0)
			.sort((a, b) => b.value - a.value);
		const sum = rows.reduce((total, r) => total + r.value, 0);
		const name = side === 'expense' ? 'Expenses' : 'Income';
		const rest = stacks.estimate?.index === i ? tooltipEstimate(tooltipRow(name, stacks.estimate.value)) : '';
		return `${tooltipTitle(month)}${rows.map((r) => tooltipRow(r.name, r.value, r.color)).join('')}${tooltipRow(name, sum)}${rest}`;
	}

	/** Category names are the user's text: shown as text, not as markup */
	const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

</script>

<div class="layers">
	<Segmented bind:value={view} options={VIEWS} label="Chart" />
	{#if view === 'totals'}
		<label><input type="checkbox" bind:checked={showNet} /> <span class="swatch net"></span>Net</label>
		<label><input type="checkbox" bind:checked={showBalance} /> <span class="swatch balance"></span>Balance</label>
	{:else}
		<span class="legend">
			{side === 'expense' ? 'Expenses' : 'Income'}
			{stacks?.more ? `of the ${TOP_CATEGORIES} largest categories` : 'by category'}{filter.current.categories.length === 1 ? '' : `; ${touchFirst ? 'tap' : 'click'} one to show only it`}
		</span>
	{/if}
</div>
<!-- the numbers are in the tooltip and in the totals below; the chart itself is for looking at -->
<div aria-hidden="true">
	<div class="chart" bind:clientWidth={width}>
		{#if width > 0 && months.length > 0}
			<!-- svelte-ignore a11y_no_static_element_interactions (made for the mouse and touch: the period can also be set with the keyboard in the filter dialog) -->
			<svg
				bind:this={svg}
				width={width}
				height={HEIGHT}
				data-first={months[shown.start]}
				data-last={months[shown.end]}
				{onpointerdown}
				{onpointermove}
				{onpointerup}
				onpointercancel={onpointerup}
				onpointerleave={(event) => event.pointerType === 'mouse' && pointers.size === 0 && (hovered = null)}
			>
				<!-- the filter's period -->
				{#if selection && selection.end >= shown.start && selection.start <= shown.end}
					{@const from = Math.max(selection.start, shown.start)}
					{@const to = Math.min(selection.end, shown.end)}
					<rect class="period" x={columnX(from)} y={TOP} width={(to - from + 1) * band} height={AXIS - TOP} />
				{/if}
				{#if hovered}<rect class="pointer" x={columnX(hovered.index)} y={TOP} width={band} height={AXIS - TOP} />{/if}
				{#each valueScale.ticks as t (t)}
					<line class="grid" x1={left} x2={left + plotWidth} y1={y(t)} y2={y(t)} />
					<text class="tick" x={left - 6} y={y(t) + 4}>{axisEuros.format(t)}</text>
				{/each}
				{#if balanceScale}
					{#each balanceScale.ticks as t (t)}
						<text class="tick balance" x={left + plotWidth + 6} y={balanceY(t) + 4}>{axisEuros.format(t)}</text>
					{/each}
				{/if}
				{#each visible as column, k (shown.start + k)}
					{@const i = shown.start + k}
					{@const x = columnX(i) + (band - barWidth) / 2}
					{#each [...column.up, ...column.down] as bar, b (b)}
						{@const top = y(Math.max(bar.from, bar.to))}
						{@const height = Math.max(0, Math.abs(y(bar.from) - y(bar.to)))}
						{#if bar.kind === 'projected'}
							<!-- where the month is heading: an outline with a dashed border -->
							<rect class="projected" x={x + 0.75} y={top} width={Math.max(0, barWidth - 1.5)} height={height} style:stroke={bar.color} />
						{:else}
							<rect x={x} y={top} width={barWidth} height={height} style:fill={bar.color} class:light={!stacks && column.net !== null} />
						{/if}
					{/each}
					{#if column.net !== null && column.net !== 0}
						<!-- the net: a narrow bar centered on the month, in front of income and expenses -->
						<rect
							x={columnX(i) + (band - netWidth) / 2}
							y={y(Math.max(0, column.net))}
							width={netWidth}
							height={Math.abs(y(0) - y(column.net))}
							style:fill={column.net > 0 ? 'var(--positive)' : 'var(--negative)'}
						/>
					{/if}
					{#if (shown.end - i) % labelEvery === 0}
						<text class="label" x={columnX(i) + band / 2} y={AXIS + 16}>{labels[i]}</text>
					{/if}
				{/each}
				<line class="axis" x1={left} x2={left + plotWidth} y1={y(0)} y2={y(0)} />
				{#if balanceLine}
					<!-- a wider line in the surface color under the balance: an outline that keeps it visible where it crosses bars -->
					<polyline class="balance-outline" points={balanceLine} />
					<polyline class="balance-line" points={balanceLine} />
				{/if}
				<!-- the zoom slider: all months, the shown ones marked; drag its handles or the marked part -->
				<g class="slider">
					<rect class="track" x={left} y={SLIDER.y} width={plotWidth} height={SLIDER.height} />
					{#if activity}<path class="activity" d={activity} />{/if}
					<rect class="filler" x={sliderX(shown.start)} y={SLIDER.y} width={sliderX(shown.end + 1) - sliderX(shown.start)} height={SLIDER.height} />
					{#each [sliderX(shown.start), sliderX(shown.end + 1)] as hx, h (h)}
						<rect class="handle" x={hx - 4} y={SLIDER.y - 2} width="8" height={SLIDER.height + 4} rx="2" />
					{/each}
				</g>
			</svg>
			{#if tooltip}
				<div class="tooltip" style:left="{tooltip.x}px" style:top="{tooltip.top}px" bind:offsetWidth={tooltipWidth} bind:offsetHeight={tooltipHeight}>
					{@html tooltip.html}
				</div>
			{/if}
		{/if}
	</div>
</div>
<p class="hint">
	{touchFirst ? 'Tap a month to show it. Pinch or use the slider to zoom.' : 'Click a month to show it, Shift+click for several. Zoom with the wheel or the slider.'}{current && (stacks ? stacks.estimate : estimate) ? ' Dashed: where this month is heading.' : ''}
</p>
{#if range.outside.length > 0}
	<p class="outside" role="note">
		Not in the chart, the {plural(range.outside.length, 'date seems', 'dates seem')} mistyped:
		{range.outside
			.slice(0, 3)
			.map((t) => `${formatDate(t.date)} “${t.description || 'no description'}”`)
			.join(', ')}{range.outside.length > 3 ? ', …' : ''}
	</p>
{/if}

<style>
	.chart {
		position: relative;
		height: 320px;
		/* sideways drags and pinching are the chart's (zoom, pan); scrolling up and down stays the page's */
		touch-action: pan-y;
	}
	svg {
		display: block;
		overflow: visible;
	}
	text {
		fill: var(--muted);
		font-size: 12px;
	}
	.tick {
		text-anchor: end;
	}
	.tick.balance {
		text-anchor: start;
		fill: var(--accent);
	}
	.label {
		text-anchor: middle;
	}
	.grid {
		stroke: var(--border);
	}
	.axis {
		stroke: var(--control-border);
	}
	.period {
		fill: var(--accent-soft);
	}
	.pointer {
		fill: color-mix(in srgb, var(--muted) 12%, transparent);
	}
	rect.light {
		opacity: 0.35;
	}
	.projected {
		fill: none;
		stroke-width: 1.5;
		stroke-dasharray: 4 3;
	}
	polyline {
		fill: none;
		stroke-linejoin: round;
		stroke-linecap: round;
	}
	.balance-outline {
		stroke: var(--surface);
		stroke-width: 7;
	}
	.balance-line {
		stroke: var(--accent);
		stroke-width: 3;
	}
	.slider .track {
		fill: none;
		stroke: var(--border);
	}
	.slider .activity {
		fill: var(--border);
	}
	.slider .filler {
		fill: var(--accent-soft);
		cursor: grab;
	}
	.slider .handle {
		fill: var(--surface);
		stroke: var(--muted);
		cursor: ew-resize;
	}
	.tooltip {
		position: absolute;
		z-index: 1;
		min-width: 11rem;
		padding: 0.5rem 0.65rem;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		background: var(--surface);
		color: var(--text);
		font-size: 0.85rem;
		box-shadow: 0 6px 16px rgb(0 0 0 / 0.15);
		pointer-events: none;
		white-space: nowrap;
	}
	.layers {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.5rem 1rem;
		font-size: 0.9rem;
		color: var(--muted);
	}
	.layers > :global(:first-child) {
		margin-right: auto;
	}
	.legend {
		font-size: 0.85rem;
	}
	.layers label {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		cursor: pointer;
	}
	.layers input {
		min-height: 0;
		margin: 0;
	}
	.swatch {
		display: inline-block;
		width: 0.9rem;
	}
	.swatch.net {
		height: 0.7rem;
		background: linear-gradient(to right, var(--positive) 50%, var(--negative) 50%);
	}
	.swatch.balance {
		height: 3px;
		background: var(--accent);
	}
	.hint,
	.outside {
		margin: 0.5rem 0 0;
		color: var(--muted);
		font-size: 0.85rem;
	}
	.outside {
		color: var(--warning);
	}
</style>
