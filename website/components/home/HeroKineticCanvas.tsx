"use client";

import { useEffect, useRef } from "react";

interface HeroKineticCanvasProps {
  burstKey: number;
  paused: boolean;
}

interface RibbonParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  phase: number;
  trail: { x: number; y: number }[];
}

interface BurstParticle {
  x: number;
  y: number;
  tx: number;
  ty: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  trail: { x: number; y: number }[];
}

interface Shockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
  color: string;
}

const PALETTE = ["#2563eb", "#06b6d4", "#7c3aed", "#db2777", "#3b82f6"];

export function HeroKineticCanvas({ burstKey, paused }: HeroKineticCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const burstTriggerRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    burstTriggerRef.current = burstKey;
  }, [burstKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 0;
    let height = 0;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const pointer = { x: -9999, y: -9999, nx: 0, ny: 0, active: false };
    let smoothNx = 0;
    let smoothNy = 0;

    const ribbons: RibbonParticle[] = [];
    const bursts: BurstParticle[] = [];
    const waves: Shockwave[] = [];
    let lastHandledBurst = burstTriggerRef.current;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(rect.width, 320);
      height = Math.max(rect.height, 480);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const seedRibbons = () => {
      ribbons.length = 0;
      const count = width < 768 ? 28 : 54;
      for (let i = 0; i < count; i++) {
        const y = height * (0.14 + Math.random() * 0.72);
        ribbons.push({
          x: Math.random() * width,
          y,
          vx: 0.7 + Math.random() * 1.4,
          vy: (Math.random() - 0.5) * 0.3,
          size: 2.2 + Math.random() * 3.0,
          color: PALETTE[i % PALETTE.length]!,
          alpha: 0.24 + Math.random() * 0.42,
          phase: Math.random() * Math.PI * 2,
          trail: [],
        });
      }
    };

    const spawnPressBurst = () => {
      const stageX = width >= 1024 ? width * 0.73 : width * 0.5;
      const stageY = width >= 1024 ? height * 0.52 : height * 0.68;
      const originX = width >= 1024 ? width * 0.62 : width * 0.32;
      const originY = width >= 1024 ? height * 0.22 : height * 0.46;
      const count = width < 768 ? 64 : 135;

      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
        const spreadX = (Math.random() - 0.5) * (width >= 1024 ? 360 : 220);
        const spreadY = (Math.random() - 0.5) * (width >= 1024 ? 320 : 200);
        const startX = originX + (Math.random() - 0.5) * 180;
        const startY = originY + (Math.random() - 0.5) * 60;
        bursts.push({
          x: startX,
          y: startY,
          tx: stageX + spreadX * 0.75 + Math.cos(angle) * 44,
          ty: stageY + spreadY * 0.75 + Math.sin(angle) * 44,
          vx: (Math.random() - 0.5) * 7,
          vy: (Math.random() - 0.5) * 7 - 2,
          size: 2.4 + Math.random() * 3.6,
          color: PALETTE[i % PALETTE.length]!,
          life: 0,
          maxLife: 48 + Math.random() * 28,
          trail: [],
        });
      }

      waves.push(
        {
          x: stageX,
          y: stageY,
          radius: 36,
          maxRadius: width >= 1024 ? 310 : 190,
          alpha: 0.42,
          color: "#2563eb",
        },
        {
          x: stageX,
          y: stageY,
          radius: 14,
          maxRadius: width >= 1024 ? 250 : 150,
          alpha: 0.34,
          color: "#db2777",
        },
      );
    };

    const draw3DWaveMesh = (t: number) => {
      const cols = width < 768 ? 11 : 17;
      const rows = width < 768 ? 7 : 10;
      const cx = width >= 1024 ? width * 0.69 : width * 0.5;
      const cy = width >= 1024 ? height * 0.52 : height * 0.56;
      const fov = 640;
      const rotY = smoothNx * 0.24 + Math.sin(t * 0.28) * 0.14;
      const rotX = 0.58 + smoothNy * 0.16 + Math.cos(t * 0.22) * 0.06;
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);

      const projected: { x: number; y: number; depth: number; hueIdx: number }[][] = [];
      const spacingX = width < 768 ? 46 : 62;
      const spacingZ = width < 768 ? 46 : 58;

      for (let r = 0; r < rows; r++) {
        const rowArr: { x: number; y: number; depth: number; hueIdx: number }[] = [];
        for (let c = 0; c < cols; c++) {
          const gx = (c - (cols - 1) / 2) * spacingX;
          const gz = (r - (rows - 1) / 2) * spacingZ;
          const dist = Math.hypot(gx, gz) * 0.011;
          const gy =
            Math.sin(dist * 1.4 - t * 1.15) * 28 +
            Math.cos(gx * 0.012 + t * 0.85) * 18 +
            Math.sin(gz * 0.015 - t * 0.7) * 12;

          // Rotate Y then X
          const rx = gx * cosY - gz * sinY;
          const rz1 = gx * sinY + gz * cosY;
          const ry = gy * cosX - rz1 * sinX;
          const rz = gy * sinX + rz1 * cosX + 540;

          const scale = fov / Math.max(120, rz);
          rowArr.push({
            x: cx + rx * scale,
            y: cy + ry * scale,
            depth: Math.max(0.15, Math.min(1, scale * 0.85)),
            hueIdx: (c + r) % PALETTE.length,
          });
        }
        projected.push(rowArr);
      }

      // Draw luminous depth-faded 3D lattice filaments
      ctx.lineWidth = 1;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const p = projected[r]![c]!;
          if (c + 1 < cols) {
            const right = projected[r]![c + 1]!;
            const alpha = Math.min(p.depth, right.depth) * 0.16;
            ctx.strokeStyle = `rgba(37, 99, 235, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(right.x, right.y);
            ctx.stroke();
          }
          if (r + 1 < rows) {
            const down = projected[r + 1]![c]!;
            const alpha = Math.min(p.depth, down.depth) * 0.14;
            ctx.strokeStyle = `rgba(124, 58, 237, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(down.x, down.y);
            ctx.stroke();
          }
        }
      }

      // Draw glowing 3D vertices
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const p = projected[r]![c]!;
          const rad = 1.6 + p.depth * 2.2;
          ctx.globalAlpha = p.depth * 0.52;
          ctx.fillStyle = PALETTE[p.hueIdx]!;
          ctx.beginPath();
          ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      // Floating 3D orbital prism rings around the stage
      const drawRing = (radius: number, tiltA: number, tiltB: number, color: string, opacity: number) => {
        ctx.beginPath();
        const segs = 72;
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const x0 = Math.cos(a) * radius;
          const y0 = Math.sin(a) * radius * Math.cos(tiltA);
          const z0 = Math.sin(a) * radius * Math.sin(tiltA);

          const rx = x0 * Math.cos(tiltB) - z0 * Math.sin(tiltB);
          const rz1 = x0 * Math.sin(tiltB) + z0 * Math.cos(tiltB);
          const ry = y0 * cosX - rz1 * sinX;
          const rz = y0 * sinX + rz1 * cosX + 540;
          const sc = fov / Math.max(120, rz);
          const sx = cx + rx * sc;
          const sy = cy + ry * sc;
          if (i === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.strokeStyle = color;
        ctx.globalAlpha = opacity;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.globalAlpha = 1;
      };

      const ringScale = width < 768 ? 0.65 : 1;
      drawRing(255 * ringScale, 0.95 + Math.sin(t * 0.35) * 0.15, t * 0.22 + smoothNx * 0.4, "#06b6d4", 0.26);
      drawRing(305 * ringScale, 1.35 + Math.cos(t * 0.28) * 0.12, -t * 0.17 + smoothNy * 0.4, "#7c3aed", 0.22);
      drawRing(355 * ringScale, 0.68, t * 0.11, "#db2777", 0.16);
    };

    const drawAmbientAurora = (t: number) => {
      const blobs = [
        {
          x: width * (0.2 + Math.sin(t * 0.21) * 0.04),
          y: height * (0.22 + Math.cos(t * 0.18) * 0.04),
          r: Math.max(width, height) * 0.36,
          c0: "rgba(37, 99, 235, 0.12)",
          c1: "rgba(37, 99, 235, 0)",
        },
        {
          x: width * (0.78 + Math.cos(t * 0.24) * 0.04),
          y: height * (0.34 + Math.sin(t * 0.2) * 0.05),
          r: Math.max(width, height) * 0.4,
          c0: "rgba(124, 58, 237, 0.13)",
          c1: "rgba(124, 58, 237, 0)",
        },
        {
          x: width * (0.64 + Math.sin(t * 0.17) * 0.05),
          y: height * (0.76 + Math.cos(t * 0.19) * 0.04),
          r: Math.max(width, height) * 0.34,
          c0: "rgba(6, 182, 212, 0.12)",
          c1: "rgba(6, 182, 212, 0)",
        },
      ];

      for (const b of blobs) {
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0, b.c0);
        g.addColorStop(1, b.c1);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
      }
    };

    const drawFrame = (t: number, stepSimulation: boolean) => {
      ctx.clearRect(0, 0, width, height);
      drawAmbientAurora(t);

      smoothNx += (pointer.nx - smoothNx) * 0.06;
      smoothNy += (pointer.ny - smoothNy) * 0.06;

      draw3DWaveMesh(t);

      if (stepSimulation && burstTriggerRef.current !== lastHandledBurst) {
        lastHandledBurst = burstTriggerRef.current;
        spawnPressBurst();
      }

      // Flowing optical ribbon particles
      for (const p of ribbons) {
        if (stepSimulation) {
          p.trail.push({ x: p.x, y: p.y });
          if (p.trail.length > 14) p.trail.shift();

          const waveVy = Math.sin(p.x * 0.006 + t * 1.4 + p.phase) * 0.55;
          p.x += p.vx;
          p.y += p.vy + waveVy;

          if (pointer.active) {
            const dx = p.x - pointer.x;
            const dy = p.y - pointer.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < 24000 && d2 > 1) {
              const d = Math.sqrt(d2);
              const force = (1 - d / 155) * 1.9;
              p.x += (dx / d) * force;
              p.y += (dy / d) * force;
            }
          }

          if (p.x > width + 32) {
            p.x = -24;
            p.y = height * (0.14 + Math.random() * 0.72);
            p.trail.length = 0;
          }
          if (p.y < -20) p.y = height + 10;
          if (p.y > height + 20) p.y = -10;
        }

        if (p.trail.length > 1) {
          ctx.beginPath();
          for (let i = 0; i < p.trail.length; i++) {
            const pt = p.trail[i]!;
            if (i === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          }
          ctx.strokeStyle = p.color;
          ctx.globalAlpha = p.alpha * 0.35;
          ctx.lineWidth = p.size * 0.7;
          ctx.lineCap = "round";
          ctx.stroke();
        }

        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.65, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Press-burst ink vortex particles
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i]!;
        if (stepSimulation) {
          b.life += 1;
          b.trail.push({ x: b.x, y: b.y });
          if (b.trail.length > 8) b.trail.shift();

          const dx = b.tx - b.x;
          const dy = b.ty - b.y;
          b.vx = b.vx * 0.88 + dx * 0.068;
          b.vy = b.vy * 0.88 + dy * 0.068;
          b.x += b.vx;
          b.y += b.vy;
        }

        const progress = b.life / b.maxLife;
        const alpha = progress < 0.15 ? progress / 0.15 : Math.max(0, 1 - (progress - 0.15) / 0.85);

        if (b.trail.length > 1) {
          ctx.beginPath();
          for (let k = 0; k < b.trail.length; k++) {
            const pt = b.trail[k]!;
            if (k === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          }
          ctx.strokeStyle = b.color;
          ctx.globalAlpha = alpha * 0.55;
          ctx.lineWidth = b.size * 0.85;
          ctx.lineCap = "round";
          ctx.stroke();
        }

        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.size * (1 - progress * 0.45), 0, Math.PI * 2);
        ctx.fill();

        if (b.life >= b.maxLife) bursts.splice(i, 1);
      }
      ctx.globalAlpha = 1;

      // Expanding prism shockwaves
      for (let i = waves.length - 1; i >= 0; i--) {
        const w = waves[i]!;
        if (stepSimulation) {
          w.radius += (w.maxRadius - w.radius) * 0.095;
          w.alpha *= 0.92;
        }
        ctx.beginPath();
        ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2);
        ctx.strokeStyle = w.color;
        ctx.globalAlpha = w.alpha;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        if (w.alpha < 0.012) waves.splice(i, 1);
      }
      ctx.globalAlpha = 1;

      // Subtle pointer specular halo
      if (pointer.active && stepSimulation) {
        const halo = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 160);
        halo.addColorStop(0, "rgba(37, 99, 235, 0.11)");
        halo.addColorStop(0.55, "rgba(124, 58, 237, 0.05)");
        halo.addColorStop(1, "rgba(124, 58, 237, 0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, 160, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.nx = ((pointer.x / Math.max(width, 1)) - 0.5) * 2;
      pointer.ny = ((pointer.y / Math.max(height, 1)) - 0.5) * 2;
      pointer.active = pointer.x >= 0 && pointer.x <= width && pointer.y >= 0 && pointer.y <= height;
    };

    const onPointerLeave = () => {
      pointer.active = false;
      pointer.nx = 0;
      pointer.ny = 0;
    };

    resize();
    seedRibbons();

    window.addEventListener("resize", () => {
      resize();
      seedRibbons();
      if (reducedMotion || pausedRef.current) drawFrame(0.6, false);
    });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave);

    if (reducedMotion) {
      drawFrame(0.6, false);
      return () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerleave", onPointerLeave);
      };
    }

    let rafId = 0;
    let elapsed = 0.6;
    let lastTs = performance.now();

    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (!pausedRef.current) {
        elapsed += dt;
        drawFrame(elapsed, true);
      } else {
        drawFrame(elapsed, false);
      }
      rafId = window.requestAnimationFrame(loop);
    };

    rafId = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
