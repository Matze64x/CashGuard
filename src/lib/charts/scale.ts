/** Value axes for the charts (own SVG charts: no chart library) */

export interface Scale {
	/** The axis' ends: round values, always including 0 (bars start there) */
	min: number;
	max: number;
	/** Grid lines and labels, from `min` to `max` */
	ticks: number[];
}

/**
 * A value axis for `values` with round steps (1, 2, 2.5 or 5 × a power of ten), about `count` ticks.
 * (After Discipline's `niceTicks`, extended to negative values.)
 */
export function niceScale(values: readonly number[], count = 5): Scale {
	const low = Math.min(0, ...values.filter(Number.isFinite));
	const high = Math.max(0, ...values.filter(Number.isFinite));
	if (high === low) return { min: 0, max: 1, ticks: [0, 1] };
	const raw = (high - low) / Math.max(1, count - 1);
	const power = 10 ** Math.floor(Math.log10(raw));
	const step = [1, 2, 2.5, 5, 10].map((f) => f * power).find((s) => s >= raw * (1 - 1e-9))!;
	const min = Math.floor(low / step + 1e-9) * step;
	const max = Math.ceil(high / step - 1e-9) * step;
	const ticks: number[] = [];
	for (let i = 0; min + i * step <= max + step * 1e-9; i++) ticks.push(round(min + i * step));
	return { min: round(min), max: round(max), ticks };
}

/** (floating point noise off: 0.30000000000000004 → 0.3) */
const round = (value: number) => Math.round(value * 1e6) / 1e6;
