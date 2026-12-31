import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import DensitySlider, { useDensityWheel } from '../../src/ui/components/DensitySlider';

function WheelHarness({ value, onChange }) {
  const onWheel = useDensityWheel(value, onChange);
  return <div data-testid="grid" onWheel={onWheel} />;
}

describe('DensitySlider', () => {
  test('renders flanked zoom icons and steps smaller/larger within bounds', () => {
    const onChange = jest.fn();
    const { rerender } = render(<DensitySlider value={1} onChange={onChange} />);

    const smaller = screen.getByRole('button', { name: '缩小缩略图' });
    const larger = screen.getByRole('button', { name: '放大缩略图' });
    const slider = screen.getByRole('slider', { name: '缩略图大小' });

    expect(smaller).toBeEnabled();
    expect(larger).toBeEnabled();
    expect(slider).toHaveValue('1');

    fireEvent.click(smaller);
    expect(onChange).toHaveBeenLastCalledWith(0);

    fireEvent.click(larger);
    expect(onChange).toHaveBeenLastCalledWith(2);

    fireEvent.change(slider, { target: { value: '2' } });
    expect(onChange).toHaveBeenLastCalledWith(2);

    rerender(<DensitySlider value={0} onChange={onChange} />);
    expect(screen.getByRole('button', { name: '缩小缩略图' })).toBeDisabled();

    rerender(<DensitySlider value={2} onChange={onChange} />);
    expect(screen.getByRole('button', { name: '放大缩略图' })).toBeDisabled();
  });

  test('steps density on Cmd+Wheel / Ctrl+Wheel and ignores unmodified wheel', () => {
    const onChange = jest.fn();
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000);
    render(<WheelHarness value={1} onChange={onChange} />);
    const grid = screen.getByTestId('grid');

    fireEvent.wheel(grid, { deltaY: -100 });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.wheel(grid, { deltaY: -100, metaKey: true });
    expect(onChange).toHaveBeenCalledWith(2);

    // Throttled within 120ms
    nowSpy.mockReturnValue(1050);
    fireEvent.wheel(grid, { deltaY: 100, metaKey: true });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Steps again after throttle window
    nowSpy.mockReturnValue(1200);
    fireEvent.wheel(grid, { deltaY: 100, ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith(0);

    nowSpy.mockRestore();
  });
});
