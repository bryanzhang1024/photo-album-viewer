/** @jest-environment node */

const { intakeTimestamp } = require('../../src/common/cosFirstIntake');

describe('intakeTimestamp', () => {
  test.each([
    ['2024-02-29', '2024-02-28T16:00:00Z'],
    ['2024-02-29T12:30:00.125-05:30', '2024-02-29T18:00:00.125Z'],
    ['2024-02-29T12:30:00Z', '2024-02-29T12:30:00Z']
  ])('parses %s with its explicit zone or the library calendar zone', (input, expected) => {
    expect(intakeTimestamp(input)).toBe(Date.parse(expected));
  });

  test.each([
    null,
    1709164800000,
    '2023-02-29',
    '2024-04-31T12:30:00+08:00',
    '2024-02-29T24:00:00Z',
    '2024-02-29T12:30:00+08:60',
    '2024-02-29T12:30:00',
    '2024-02-29\n'
  ])('rejects invalid or ambiguous input %p', input => {
    expect(intakeTimestamp(input)).toBeNaN();
  });
});
