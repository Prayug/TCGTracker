import { createEventLoopBreather } from '../eventLoop';

describe('createEventLoopBreather', () => {
  it('lets waiting work run before a long loop ends', async () => {
    const breathe = createEventLoopBreather(0);
    let otherRan = false;
    setImmediate(() => {
      otherRan = true;
    });
    for (let i = 0; i < 5 && !otherRan; i++) await breathe();
    expect(otherRan).toBe(true);
  });

  it('does not give up the thread before the slice is used', async () => {
    const breathe = createEventLoopBreather(60_000);
    let otherRan = false;
    setImmediate(() => {
      otherRan = true;
    });
    for (let i = 0; i < 50; i++) await breathe();
    expect(otherRan).toBe(false);
  });
});
