// Accumulation rasterizer with float32 arithmetic, following the algorithm of
// golang.org/x/image/vector (floating-point path) so coverage values match the Go
// renderer. Non-zero winding; coverage ≥ 0.5 → black (layout-rules §4.7).

const f = Math.fround;

export class CoverageRasterizer {
  readonly buf: Float32Array;
  private penX = 0;
  private penY = 0;
  private firstX = 0;
  private firstY = 0;
  private open = false;

  constructor(readonly width: number, readonly height: number) {
    this.buf = new Float32Array(Math.max(0, width * height));
  }

  moveTo(x: number, y: number) {
    this.closePath();
    this.firstX = this.penX = f(x);
    this.firstY = this.penY = f(y);
    this.open = true;
  }

  closePath() {
    if (this.open && (this.penX !== this.firstX || this.penY !== this.firstY)) this.lineTo(this.firstX, this.firstY);
    this.open = false;
  }

  lineTo(bx: number, by: number) {
    bx = f(bx);
    by = f(by);
    let ax = this.penX;
    let ay = this.penY;
    this.penX = bx;
    this.penY = by;
    let dir = 1;
    if (ay > by) {
      dir = -1;
      [ax, ay, bx, by] = [bx, by, ax, ay];
    }
    if (f(by - ay) <= 0.000001) return;
    const dxdy = f(f(bx - ax) / f(by - ay));
    const width = this.width;
    const len = this.buf.length;
    const buf = this.buf;

    let x = ax;
    let y = Math.trunc(ay);
    let yMax = Math.ceil(by);
    if (yMax > this.height) yMax = this.height;

    for (; y < yMax; y++) {
      const dy = f(Math.min(f(y + 1), by) - Math.max(f(y), ay));
      const xNext = f(x + f(dy * dxdy));
      if (y < 0) {
        x = xNext;
        continue;
      }
      const row = y * width;
      const add = (xi: number, v: number) => {
        const i = row + (xi < 0 ? 0 : xi < width ? xi : width);
        if (i < len) buf[i] = f(buf[i] + v);
      };
      const d = f(dy * dir);
      let x0 = x;
      let x1 = xNext;
      if (x > xNext) {
        x0 = xNext;
        x1 = x;
      }
      const x0i = Math.trunc(x0);
      const x0Floor = f(x0i);
      const x1i = Math.trunc(Math.ceil(x1));
      const x1Ceil = f(x1i);

      if (x1i <= x0i + 1) {
        const xmf = f(f(f(0.5) * f(x + xNext)) - x0Floor);
        add(x0i, f(d - f(d * xmf)));
        add(x0i + 1, f(d * xmf));
      } else {
        const s = f(1 / f(x1 - x0));
        const x0f = f(x0 - x0Floor);
        const oneMinusX0f = f(1 - x0f);
        const a0 = f(f(f(0.5 * s) * oneMinusX0f) * oneMinusX0f);
        const x1f = f(f(x1 - x1Ceil) + 1);
        const am = f(f(f(0.5 * s) * x1f) * x1f);
        add(x0i, f(d * a0));
        if (x1i === x0i + 2) {
          add(x0i + 1, f(d * f(f(1 - a0) - am)));
        } else {
          const a1 = f(s * f(1.5 - x0f));
          add(x0i + 1, f(d * f(a1 - a0)));
          const dTimesS = f(d * s);
          for (let xi = x0i + 2; xi < x1i - 1; xi++) add(xi, dTimesS);
          const a2 = f(a1 + f(s * f(x1i - x0i - 3)));
          add(x1i - 1, f(d * f(f(1 - a2) - am)));
        }
        add(x1i, f(d * am));
      }
      x = xNext;
    }
  }

  quadTo(bx: number, by: number, cx: number, cy: number) {
    bx = f(bx); by = f(by); cx = f(cx); cy = f(cy);
    const ax = this.penX;
    const ay = this.penY;
    const devsq = devSquared(ax, ay, bx, by, cx, cy);
    if (devsq >= 0.333) {
      const n = 1 + Math.trunc(Math.sqrt(Math.sqrt(3 * devsq)));
      let t = 0;
      const nInv = f(1 / n);
      for (let i = 0; i < n - 1; i++) {
        t = f(t + nInv);
        const [abx, aby] = lerp(t, ax, ay, bx, by);
        const [bcx, bcy] = lerp(t, bx, by, cx, cy);
        const [px, py] = lerp(t, abx, aby, bcx, bcy);
        this.lineTo(px, py);
      }
    }
    this.lineTo(cx, cy);
  }

  cubeTo(bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
    bx = f(bx); by = f(by); cx = f(cx); cy = f(cy); dx = f(dx); dy = f(dy);
    const ax = this.penX;
    const ay = this.penY;
    let devsq = devSquared(ax, ay, bx, by, dx, dy);
    const alt = devSquared(ax, ay, cx, cy, dx, dy);
    if (devsq < alt) devsq = alt;
    if (devsq >= 0.333) {
      const n = 1 + Math.trunc(Math.sqrt(Math.sqrt(3 * devsq)));
      let t = 0;
      const nInv = f(1 / n);
      for (let i = 0; i < n - 1; i++) {
        t = f(t + nInv);
        const [abx, aby] = lerp(t, ax, ay, bx, by);
        const [bcx, bcy] = lerp(t, bx, by, cx, cy);
        const [cdx, cdy] = lerp(t, cx, cy, dx, dy);
        const [abcx, abcy] = lerp(t, abx, aby, bcx, bcy);
        const [bcdx, bcdy] = lerp(t, bcx, bcy, cdx, cdy);
        const [px, py] = lerp(t, abcx, abcy, bcdx, bcdy);
        this.lineTo(px, py);
      }
    }
    this.lineTo(dx, dy);
  }

  /** Accumulate into a 0/1 mask (OR-ed into `out`). */
  accumulateInto(out: Uint8Array, threshold = 0.5) {
    let acc = 0;
    const buf = this.buf;
    for (let i = 0; i < buf.length; i++) {
      acc = f(acc + buf[i]);
      let a = acc < 0 ? -acc : acc;
      if (a > 1) a = 1;
      if (a >= threshold) out[i] = 1;
    }
  }
}

function devSquared(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const devx = f(f(ax - f(2 * bx)) + cx);
  const devy = f(f(ay - f(2 * by)) + cy);
  return f(f(devx * devx) + f(devy * devy));
}

function lerp(t: number, px: number, py: number, qx: number, qy: number): [number, number] {
  return [f(px + f(t * f(qx - px))), f(py + f(t * f(qy - py)))];
}

/** Fill a polygon (non-zero, coverage ≥ 0.5) into mask. */
export function fillPolygon(mask: Uint8Array, w: number, h: number, pts: Array<[number, number]>) {
  if (pts.length < 3 || w <= 0 || h <= 0) return;
  const r = new CoverageRasterizer(w, h);
  r.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) r.lineTo(pts[i][0], pts[i][1]);
  r.closePath();
  r.accumulateInto(mask);
}
