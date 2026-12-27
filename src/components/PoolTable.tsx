import { useEffect, useRef } from "react";
import "./PoolTable.css";

type Ball = {
  x: number; z: number; vx: number; vz: number;
  cue?: boolean; number?: number; out?: boolean;
  screenX?: number; screenY?: number;
};

type Point3 = [number, number, number];

export default function PoolTable() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const L = 200, D = 100, R = 8, O = 22, F = 1100;
    const RX = 285, RZ = 180, cp = 0.81, sp = 0.586, TAU = Math.PI * 2;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pockets: [number, number][] = [
      [-L, -D], [0, -D - 4], [L, -D], [-L, D], [0, D + 4], [L, D],
    ];
    const wood = ["#8b6843", "#51351f", "#392518"];
    const felt = ["#245b43", "#174a36", "#103b2b"];
    const ringText = "CROWN BILLIARDS  •  ИСКУССТВО ТОЧНОГО УДАРА  •  ".repeat(2).split("");
    let width = 0, height = 0, dpr = 1, scale = 1, cosine = 1, sine = 0, centerY = 0;
    let rotation = 0, pointerX = 0, pointerMoved = 0, isDragging = false, animation = 0;
    let sunk = 0;
    let balls: Ball[] = [];

    const score = canvas.parentElement?.querySelector<HTMLElement>(".pool-table-score");

    function reset() {
      sunk = 0;
      balls = [{ x: -110, z: 0, vx: 0, vz: 0, cue: true }];
      let number = 1;
      for (let row = 0; row < 5; row++) {
        for (let column = 0; column <= row; column++) {
          balls.push({
            x: 60 + row * R * 1.76,
            z: (column - row / 2) * R * 2.04,
            vx: 0, vz: 0, number: number++,
          });
        }
      }
      updateScore();
    }

    function updateScore() {
      if (score) score.textContent = sunk < 15 ? "Забито: " + sunk + " из 15" : "Партия! Соберите заново";
    }

    function moving() {
      return balls.some((ball) => !ball.out && (ball.vx !== 0 || ball.vz !== 0));
    }

    function hit(target?: Ball) {
      const cue = balls[0];
      if (!cue || cue.out || moving()) return;
      const object = target || balls.find((ball) => !ball.cue && !ball.out);
      if (!object) return;
      const angle = Math.atan2(object.z - cue.z, object.x - cue.x);
      cue.vx = Math.cos(angle) * 15;
      cue.vz = Math.sin(angle) * 15;
    }

    function step() {
      for (let pass = 0; pass < 4; pass++) {
        for (const ball of balls) {
          if (ball.out) continue;
          ball.x += ball.vx / 4;
          ball.z += ball.vz / 4;
          if (pockets.some((pocket) => Math.hypot(ball.x - pocket[0], ball.z - pocket[1]) < 15)) {
            ball.out = true;
            ball.vx = 0;
            ball.vz = 0;
            if (!ball.cue) {
              sunk++;
              updateScore();
            }
            continue;
          }
          if (Math.abs(ball.x) > L - R) {
            ball.x = Math.sign(ball.x) * (L - R);
            ball.vx *= -0.85;
          }
          if (Math.abs(ball.z) > D - R) {
            ball.z = Math.sign(ball.z) * (D - R);
            ball.vz *= -0.85;
          }
          ball.vx *= 0.996;
          ball.vz *= 0.996;
          if (Math.hypot(ball.vx, ball.vz) < 0.08) {
            ball.vx = 0;
            ball.vz = 0;
          }
        }

        balls.forEach((a, index) => balls.slice(index + 1).forEach((b) => {
          if (a.out || b.out) return;
          const dx = b.x - a.x, dz = b.z - a.z, distance = Math.hypot(dx, dz);
          if (!distance || distance >= 2 * R) return;
          const nx = dx / distance, nz = dz / distance, overlap = (2 * R - distance) / 2;
          a.x -= nx * overlap; a.z -= nz * overlap;
          b.x += nx * overlap; b.z += nz * overlap;
          const impulse = ((a.vx - b.vx) * nx + (a.vz - b.vz) * nz) * 0.97;
          if (impulse > 0) {
            a.vx -= impulse * nx; a.vz -= impulse * nz;
            b.vx += impulse * nx; b.vz += impulse * nz;
          }
        }));
      }
      const cue = balls[0];
      if (cue?.out && !moving()) {
        cue.out = false;
        cue.x = -110;
        cue.z = 0;
      }
    }

    function project(x: number, y: number, z: number) {
      const rotatedX = x * cosine - z * sine;
      const rotatedZ = x * sine + z * cosine;
      const depth = rotatedZ * cp + y * sp;
      const perspective = F / (F - depth);
      return {
        x: width / 2 + rotatedX * perspective * scale,
        y: centerY - (y * cp - rotatedZ * sp) * perspective * scale,
        depth,
        factor: perspective * scale,
      };
    }

    function polygon(points: Point3[], fill: string | CanvasGradient | CanvasPattern) {
      ctx!.beginPath();
      points.forEach((point, index) => {
        const projected = project(point[0], point[1], point[2]);
        if (index === 0) ctx!.moveTo(projected.x, projected.y);
        else ctx!.lineTo(projected.x, projected.y);
      });
      ctx!.closePath();
      ctx!.fillStyle = fill;
      ctx!.fill();
    }

    function disc(x: number, y: number, z: number, radius: number, fill: string) {
      polygon(Array.from({ length: 18 }, (_, index) => [
        x + radius * Math.cos(index / 18 * TAU), y, z + radius * Math.sin(index / 18 * TAU),
      ] as Point3), fill);
    }

    type Box = [number, number, number, number, number, number, string, string, string];

    function drawBox(box: Box) {
      const [x0, x1, y0, y1, z0, z1, top, side, end] = box;
      const z = cosine > 0 ? z1 : z0;
      const x = sine > 0 ? x1 : x0;
      polygon([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], side);
      polygon([[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], end);
      polygon([[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], top);
    }

    function boxDepth(box: Box) {
      return project((box[0] + box[1]) / 2, 0, (box[4] + box[5]) / 2).depth;
    }

    function drawBoxes(list: Box[]) {
      list.slice().sort((a, b) => boxDepth(a) - boxDepth(b)).forEach(drawBox);
    }

    const body: Box = [-L - O, L + O, -35, 0, -D - O, D + O, "#4e321e", "#62432a", "#302015"];
    const rails: Box[] = [
      [-L - O, L + O, 0, 11, -D - O, -D, wood[0], wood[1], wood[2]],
      [-L - O, L + O, 0, 11, D, D + O, wood[0], wood[1], wood[2]],
      [-L - O, -L, 0, 11, -D, D, wood[0], wood[1], wood[2]],
      [L, L + O, 0, 11, -D, D, wood[0], wood[1], wood[2]],
      [-L, L, 0, 9, -D, 4 - D, felt[0], felt[1], felt[2]],
      [-L, L, 0, 9, D - 4, D, felt[0], felt[1], felt[2]],
      [-L, 4 - L, 0, 9, -D, D, felt[0], felt[1], felt[2]],
      [L - 4, L, 0, 9, -D, D, felt[0], felt[1], felt[2]],
    ];
    const legs: Box[] = [];
    for (const x of [-L, L - 24]) {
      for (const z of [-D, D - 24]) {
        legs.push([x, x + 24, -125, -35, z, z + 24, "#392719", "#52371f", "#26190f"]);
      }
    }

    function drawRing(front: boolean) {
      ctx!.save();
      ctx!.font = "700 9px Manrope, Arial, sans-serif";
      ctx!.textAlign = "center";
      ctx!.textBaseline = "middle";
      ringText.forEach((character, index) => {
        const angle = index / ringText.length * TAU + 0.12;
        const x = RX * Math.cos(angle);
        const z = RZ * Math.sin(angle);
        const nextX = x - RX * Math.sin(angle) * 0.03;
        const nextZ = z + RZ * Math.cos(angle) * 0.03;
        const point = project(x, 8, z);
        if ((point.depth >= 0) !== front) return;
        const next = project(nextX, 8, nextZ);
        ctx!.save();
        ctx!.translate(point.x, point.y);
        ctx!.rotate(Math.atan2(next.y - point.y, next.x - point.x) + Math.PI / 2);
        ctx!.globalAlpha = front ? 0.94 : 0.4;
        ctx!.fillStyle = character === "•" ? "#d8bb7b" : "#e8e0c9";
        ctx!.fillText(character, 0, 0);
        ctx!.restore();
      });
      ctx!.restore();
    }

    function render(time: number) {
      if (!ctx) return;
      const yaw = (width < 600 ? Math.PI / 2 : 0) + rotation + (reducedMotion ? 0 : Math.sin(time * 0.00025) * 0.18);
      cosine = Math.cos(yaw);
      sine = Math.sin(yaw);
      scale = Math.min(width / Math.hypot(RX * cosine, RZ * sine) / 2.15, height / 400);
      centerY = height / 2 - 42 * scale;
      step();

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      drawBoxes(legs);
      drawRing(false);
      drawBox(body);

      const center = project(0, 0, 0);
      const glow = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, 230 * scale);
      glow.addColorStop(0, "#386b4e");
      glow.addColorStop(1, "#174a36");
      polygon([[-L, 0, -D], [L, 0, -D], [L, 0, D], [-L, 0, D]], glow);
      drawBoxes(rails);

      pockets.forEach((pocket) => {
        disc(pocket[0], 11.5, pocket[1], 14, "#c7a366");
        disc(pocket[0], 12, pocket[1], 11, "#080b08");
      });

      for (const xMark of [-3, -2, -1, 1, 2, 3]) {
        for (const zMark of [-D - O / 2, D + O / 2]) disc(xMark * 50, 11.5, zMark, 2.5, "#e5d6b6");
      }
      for (const zMark of [-50, 0, 50]) {
        for (const xMark of [-L - O / 2, L + O / 2]) disc(xMark, 11.5, zMark, 2.5, "#e5d6b6");
      }

      const liveBalls = balls.filter((ball) => !ball.out);
      liveBalls.forEach((ball) => disc(ball.x + 3, 0.5, ball.z + 3, R, "#0007"));
      liveBalls.map((ball) => ({ ball, point: project(ball.x, R, ball.z) }))
        .sort((a, b) => a.point.depth - b.point.depth)
        .forEach(({ ball, point }) => {
          const radius = R * point.factor;
          const gradient = ctx!.createRadialGradient(
            point.x - radius * 0.35, point.y - radius * 0.4, radius * 0.1,
            point.x, point.y, radius,
          );
          gradient.addColorStop(0, "#ffffff");
          gradient.addColorStop(0.35, ball.cue ? "#ffe0a0" : "#f6f1e3");
          gradient.addColorStop(1, ball.cue ? "#ad792c" : "#8c887b");
          ctx!.fillStyle = gradient;
          ctx!.beginPath();
          ctx!.arc(point.x, point.y, radius, 0, TAU);
          ctx!.fill();
          ball.screenX = point.x;
          ball.screenY = point.y;
          if (ball.number && radius > 7) {
            ctx!.fillStyle = "#263329";
            ctx!.font = "700 " + radius * 0.8 + "px sans-serif";
            ctx!.textAlign = "center";
            ctx!.textBaseline = "middle";
            ctx!.fillText(String(ball.number), point.x, point.y + radius * 0.1);
          }
        });

      const cue = balls[0];
      const target = balls.find((ball) => !ball.cue && !ball.out);
      if (target && cue && !cue.out && !moving()) {
        const angle = Math.atan2(target.z - cue.z, target.x - cue.x);
        const ux = Math.cos(angle), uz = Math.sin(angle);
        const offset = R + 9 + (reducedMotion ? 0 : Math.sin(time * 0.004) * 3);
        const pointAt = (distance: number, side: number, y: number): Point3 => [
          cue.x - ux * distance - uz * side,
          y,
          cue.z - uz * distance + ux * side,
        ];
        polygon([
          pointAt(offset, 1.5, 10), pointAt(offset + 190, 4, 34),
          pointAt(offset + 190, -4, 34), pointAt(offset, -1.5, 10),
        ], "#bd9860");
        polygon([
          pointAt(offset + 120, 3, 25), pointAt(offset + 190, 4, 34),
          pointAt(offset + 190, -4, 34), pointAt(offset + 120, -3, 25),
        ], "#302016");
      }

      drawRing(true);
      animation = requestAnimationFrame(render);
    }

    function resize() {
      const rect = canvas!.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas!.width = Math.max(1, Math.round(width * dpr));
      canvas!.height = Math.max(1, Math.round(height * dpr));
    }

    function onPointerDown(event: PointerEvent) {
      pointerX = event.clientX;
      pointerMoved = 0;
      isDragging = true;
      canvas!.setPointerCapture(event.pointerId);
    }

    function onPointerMove(event: PointerEvent) {
      if (!isDragging) return;
      const delta = event.clientX - pointerX;
      pointerX = event.clientX;
      pointerMoved += Math.abs(delta);
      rotation += delta * 0.008;
    }

    function onPointerUp(event: PointerEvent) {
      if (isDragging && pointerMoved < 8) {
        const rect = canvas!.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const closest = balls.filter((ball) => !ball.cue && !ball.out).sort((a, b) => {
          const distanceA = Math.hypot((a.screenX || 0) - x, (a.screenY || 0) - y);
          const distanceB = Math.hypot((b.screenX || 0) - x, (b.screenY || 0) - y);
          return distanceA - distanceB;
        })[0];
        if (closest && Math.hypot((closest.screenX || 0) - x, (closest.screenY || 0) - y) < 42) hit(closest);
        else hit();
      }
      isDragging = false;
    }

    function onPointerCancel() {
      isDragging = false;
    }

    function onHitEvent() { hit(); }
    function onResetEvent() { reset(); }

    reset();
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerCancel);
    canvas.addEventListener("pool-table-hit", onHitEvent);
    canvas.addEventListener("pool-table-reset", onResetEvent);
    animation = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animation);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerCancel);
      canvas.removeEventListener("pool-table-hit", onHitEvent);
      canvas.removeEventListener("pool-table-reset", onResetEvent);
    };
  }, []);

  return (
    <div className="hero-table-scene">
      <canvas
        ref={canvasRef}
        className="hero-pool-table"
        role="img"
        aria-label="Интерактивная модель бильярдного стола CROWN BILLIARDS. Можно повернуть стол, нажать на шар для удара."
      />
      <div className="hero-table-controls">
        <button type="button" className="pool-table-action pool-table-hit" onClick={() => {
          const canvas = canvasRef.current;
          canvas?.dispatchEvent(new CustomEvent("pool-table-hit"));
        }}>Ударить</button>
        <button type="button" className="pool-table-action pool-table-reset" onClick={() => {
          const canvas = canvasRef.current;
          canvas?.dispatchEvent(new CustomEvent("pool-table-reset"));
        }}>Собрать заново</button>
        <span className="pool-table-score" aria-live="polite">Забито: 0 из 15</span>
      </div>
      <p className="hero-table-hint">Нажмите на шар, чтобы выполнить удар. Потяните в сторону, чтобы повернуть стол.</p>
    </div>
  );
}
