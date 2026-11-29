import {test} from 'node:test'
import assert from 'node:assert/strict'
import {calendarWeeks,localWorkshopDay} from '../../src/erp/workshop-calendar.ts'

test('calendar starts on Monday and stops exactly at delivery, leaving empty slots',()=>{
  assert.deepEqual(calendarWeeks('2026-11-24','2026-11-28'),[
    ['2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28',null],
  ])
  assert.deepEqual(calendarWeeks('2026-12-01','2026-12-09'),[
    ['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06'],
    ['2026-12-07','2026-12-08','2026-12-09',null,null,null,null],
  ])
})

test('calendar crosses months and years, retains weekends and handles a single-day delivery',()=>{
  const weeks=calendarWeeks('2026-12-29','2027-01-04')
  assert.deepEqual(weeks,[
    ['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03'],
    ['2027-01-04',null,null,null,null,null,null],
  ])
  assert.equal(calendarWeeks('2026-11-29','2026-11-29').flat().at(-1),'2026-11-29')
  assert.deepEqual(calendarWeeks('2026-11-30','2026-11-30'),[['2026-11-30',null,null,null,null,null,null]])
  assert.equal(localWorkshopDay('2026-12-01T01:05:00Z'),'2026-11-30')
})

test('invalid or out-of-scope planning windows cannot generate a misleading or unbounded calendar',()=>{
  assert.deepEqual(calendarWeeks('2026-11-29','2026-11-28'),[])
  assert.deepEqual(calendarWeeks('2026-02-30','2026-03-01'),[])
  assert.deepEqual(calendarWeeks('2026-11-28','2028-01-01'),[])
})
