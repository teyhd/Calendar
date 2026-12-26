import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const { analyticsPeriod, toSqlDateTime } = await import('../app.js');

test('event forms reject normalized impossible dates and times', () => {
    assert.equal(toSqlDateTime('2028-02-29T10:00'), '2028-02-29 10:00:00');
    for (const date of ['2026-02-29T10:00', '2027-04-31T12:30', '2026-11-02T24:00', '0000-01-01T10:00']) {
        assert.throws(() => toSqlDateTime(date));
    }
});

test('analytics groups by school date and stops today even across month ends', () => {
    const date = new Date('2027-03-30T21:15:00Z');
    assert.deepEqual(analyticsPeriod('week', date), {from: '2027-03-25', to: '2027-03-31'});
    assert.deepEqual(analyticsPeriod('month', date), {from: '2027-03-01', to: '2027-03-31'});
    assert.deepEqual(analyticsPeriod('year', new Date('2028-02-29T12:00Z')), {from: '2027-03-01', to: '2028-02-29'});
});
