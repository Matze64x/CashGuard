import { describe, expect, it } from 'vitest';
import { niceScale } from '../../src/lib/charts/scale';

describe('niceScale', () => {
	it('uses round steps and includes 0', () => {
		expect(niceScale([120, 870])).toEqual({ min: 0, max: 1000, ticks: [0, 250, 500, 750, 1000] });
	});
	it('covers negative values', () => {
		const scale = niceScale([-3200, 1900]);
		expect(scale.min).toBeLessThanOrEqual(-3200);
		expect(scale.max).toBeGreaterThanOrEqual(1900);
		expect(scale.ticks).toContain(0);
		expect(scale.ticks[0]).toBe(scale.min);
		expect(scale.ticks.at(-1)).toBe(scale.max);
	});
	it('is never empty', () => {
		expect(niceScale([])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
		expect(niceScale([0, 0])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
	});
	it('handles small values without floating point noise', () => {
		expect(niceScale([0.3])).toEqual({ min: 0, max: 0.3, ticks: [0, 0.1, 0.2, 0.3] });
	});
	it('ends exactly on a value that is a step', () => {
		expect(niceScale([-1000, 1000]).ticks).toEqual([-1000, -500, 0, 500, 1000]);
	});
});
