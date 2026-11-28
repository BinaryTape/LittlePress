// Trusted test helper only. Takes over the checker's internal deadline clock
// (`deadlineClock` in src/aegis/checker.ts, not exported from the package), so deadline time
// moves only when a test says so. A test that asserts an ok/invalid verdict therefore cannot get
// VALIDATION_TIMEOUT on a slow or busy machine, and a test that asserts a timeout makes it happen
// at a chosen point instead of relying on slowness. Transport metrics and the child's stage
// timings still use real time. Production keeps the real clock and the 1-10000 ms deadline.
import {deadlineClock} from '../../dist/aegis/checker.js';

const real={...deadlineClock};

/** Pass the node:test context to restore the real clock after the test. */
export function manualDeadlines(t){
  let now=0;
  const timers=new Set();
  Object.assign(deadlineClock,{
    now:()=>now,
    setTimer:(callback,delayMs)=>{const timer={at:now+delayMs,callback};timers.add(timer);return timer;},
    clearTimer:timer=>{timers.delete(timer);},
  });
  const restore=()=>{timers.clear();Object.assign(deadlineClock,real);};
  t?.after(restore);
  return {
    /** Move deadline time without running timers, as when the parent event loop is blocked. */
    advance(ms){now+=ms;},
    /** Move deadline time and run each deadline timer that is now due. */
    tick(ms){
      now+=ms;
      for(const timer of [...timers]) if(timer.at<=now && timers.delete(timer)) timer.callback();
    },
    restore,
  };
}
