/**
 * Dibuja en un Canvas los 21 puntos y las conexiones de cada mano, en ESPEJO (como se ve el video),
 * con la etiqueta de la mano real (Izquierda/Derecha) y su gesto. El texto se dibuja sin espejo para que se lea.
 */
const CONNECTIONS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
const COLORS = { left: '#46e0a0', right: '#ffc233' };

export class HandOverlay {
  #canvas; #ctx;
  constructor(canvas) { this.#canvas = canvas; this.#ctx = canvas.getContext('2d'); }

  clear() { this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height); }

  /** @param items [{ landmarks, side: 'left'|'right', label }]  @param w,h tamaño real del video */
  draw(items, w, h) {
    const c = this.#canvas, ctx = this.#ctx;
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }        // el canvas sigue al video (misma relación de aspecto)
    ctx.clearRect(0, 0, w, h);
    const r = Math.max(2.5, w / 160);
    for (const { landmarks: lm, side, label } of items) {
      const P = lm.map((p) => [(1 - p.x) * w, p.y * h]);                       // espejo horizontal
      const color = COLORS[side] ?? '#fff';
      ctx.lineWidth = Math.max(2, w / 260); ctx.strokeStyle = color; ctx.globalAlpha = 0.85;
      ctx.beginPath();
      for (const [a, b] of CONNECTIONS) { ctx.moveTo(...P[a]); ctx.lineTo(...P[b]); }
      ctx.stroke();
      ctx.globalAlpha = 1;
      P.forEach(([x, y], i) => {
        ctx.beginPath(); ctx.arc(x, y, i === 0 || i % 4 === 0 ? r * 1.35 : r, 0, Math.PI * 2);
        ctx.fillStyle = i % 4 === 0 && i ? '#ffffff' : '#ec4e29'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke();
      });
      if (label) {
        const [x, y] = P[0];
        ctx.font = `800 ${Math.max(12, w / 34)}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width, pad = 6, bh = Math.max(18, w / 26);
        const bx = Math.min(Math.max(4, x - tw / 2 - pad), w - tw - pad * 2 - 4), by = Math.min(h - bh - 4, y + 10);
        ctx.fillStyle = 'rgba(0,0,0,.72)'; ctx.fillRect(bx, by, tw + pad * 2, bh);
        ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(label, bx + pad, by + bh / 2);
      }
    }
  }
}
