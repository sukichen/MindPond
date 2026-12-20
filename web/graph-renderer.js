'use strict';
/* Portable graph renderer: WebGL2 when hardware acceleration is available,
 * Canvas 2D otherwise. Layout and data are identical in both paths. */
(() => {
  const TAU = Math.PI * 2;
  const COLORS = Object.assign(Object.create(null), { fact: '#55b8ff', decision: '#d48aff', lesson: '#5af0bc', skill: '#ffc96b', event: '#708ca5' });
  const hash = value => { let h = 2166136261; for (const c of String(value)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const dimensionColor=id=>COLORS[id]||(COLORS[id]='#'+[0,8,16].map(shift=>(100+((hash(id)>>>shift)&127)).toString(16).padStart(2,'0')).join(''));
  // Stable noise per ID, independent of input order, owner and dimension.
  function unit(id, salt) {
    let h=hash(salt+':'+id);
    h=Math.imul(h^(h>>>16),0x7feb352d);
    h=Math.imul(h^(h>>>15),0x846ca68b);
    return ((h^(h>>>16))>>>0)/4294967296;
  }
  const rgba = (hex, alpha = 1) => {
    const h = (COLORS[hex] || (String(hex).startsWith('#')?hex:dimensionColor(hex))).replace('#', '');
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, alpha];
  };
  const isEvent = n => n.dimension === 'event' || n.layer === 'L0';
  const identities = n => [...new Set((Array.isArray(n.dimensions) && n.dimensions.length ? n.dimensions : [n.dimension || 'fact']).filter(d => typeof d==='string' && d !== 'event').map(d=>{dimensionColor(d);return d;}))];
  const layoutSpacing=count=>Math.min(180,Math.sqrt(1280000/Math.max(1,count)));
  // Start new components in free space. Grow each branch from its actual
  // parent, then settle the edges and resolve collisions in a spatial grid.
  function layout(nodes, edges, adjacency, old, similar=new Map()) {
    const points=new Map();
    const ordered=[...nodes].sort((a,b)=>(adjacency.get(b.id)?.length||0)-(adjacency.get(a.id)?.length||0)||a.id.localeCompare(b.id));
    const spacing=layoutSpacing(nodes.length);
    const restLength=edge=>spacing*(3.8-1.7*(edge.weight??.5));
    const seed=id=>({
      x:(unit(id,2)+.42*unit(id,3)+.28*unit(id,4)-.85)*1590,
      y:(unit(id,5)+.42*unit(id,6)+.28*unit(id,7)-.85)*1040,
    });
    const semanticDistance=score=>spacing*(6-3.5*score);
    const queue=[];
    function place(id,x,y,heading){
      points.set(id,{x,y});
      queue.push({id,heading});
    }
    // On live updates seed all retained cells first, so a newcomer attached
    // to an existing component starts next to its neighbor, even after panning.
    for(const {id} of ordered){
      const p=old.get(id);
      if(p)place(id,p.x,p.y,TAU*unit(id,0));
    }
    if(points.size===nodes.length)return points;
    let cursor=0;
    function grow(){
      while(cursor<queue.length){
        const {id,heading}=queue[cursor++],p=points.get(id);
        const children=(adjacency.get(id)||[]).filter(([next])=>!points.has(next))
          .sort(([a],[b])=>a.localeCompare(b));
        children.forEach(([next,edge],i)=>{
          if(points.has(next))return;
          const angle=heading+TAU*i/children.length+(unit(next,1)-.5)*1.45;
          const distance=restLength(edge);
          place(next,p.x+distance*Math.cos(angle),p.y+distance*Math.sin(angle),angle);
        });
      }
    }
    // Always finish the real component before placing any semantic neighbors.
    // This map is local to positioning. It cannot affect degree or ripple.
    let nextSeed=0;
    function cluster(){
      grow();
      while(nextSeed<queue.length){
        const {id}=queue[nextSeed++],p=points.get(id);
        for(const [next,score] of similar.get(id)||[]){
          if(points.has(next))continue;
          // Do not push an already close match out to a fixed orbit.
          const home=seed(next),angle=TAU*unit(next,8);
          const distance=Math.min(semanticDistance(score),
            Math.max(spacing*1.15,Math.hypot(home.x-p.x,home.y-p.y)*.75));
          place(next,p.x+Math.cos(angle)*distance,p.y+Math.sin(angle)*distance,angle);
          grow();
        }
      }
    }
    cluster();
    for(const {id} of ordered){
      if(points.has(id))continue;
      const {x,y}=seed(id);
      place(id,x,y,TAU*unit(id,0));
      cluster();
    }
    const locked=id=>old.has(id);
    const rounds=old.size?6:24;
    for(let step=0;step<rounds;step++){
      const grid=new Map();
      for(const edge of edges){
        const a=points.get(edge.fromId),b=points.get(edge.toId);
        const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy)||1;
        const weight=edge.weight??.5;
        const pull=Math.max(0,1-restLength(edge)/length)*(.024+.09*weight);
        if(!locked(edge.fromId)){a.x+=dx*pull;a.y+=dy*pull;}
        if(!locked(edge.toId)){b.x-=dx*pull;b.y-=dy*pull;}
      }
      // Only move otherwise unconnected cells toward secondary matches.
      // Limit the displacement so a distant match cannot stretch a real edge.
      for(const [id,matches] of similar){
        if(locked(id)||adjacency.has(id))continue;
        const a=points.get(id);
        for(const [next,score] of matches){
          const b=points.get(next),dx=b.x-a.x,dy=b.y-a.y;
          const length=Math.hypot(dx,dy)||1;
          const pull=Math.min(spacing*.15/length,Math.max(0,1-semanticDistance(score)/length)*score*.045);
          a.x+=dx*pull;a.y+=dy*pull;
        }
      }
      const gap=spacing*.92;
      for(const [id,p] of points){
        const col=Math.floor(p.x/gap),row=Math.floor(p.y/gap);
        for(let i=col-1;i<=col+1;i++)for(let j=row-1;j<=row+1;j++){
          for(const other of grid.get(i*65536+j)||[]){
            if(locked(id)&&locked(other))continue;
            const q=points.get(other),dx=p.x-q.x,dy=p.y-q.y;
            const dist=Math.sqrt(dx*dx+dy*dy)||.001;
            if(dist>=gap)continue;
            const push=(gap-dist)/dist*((locked(id)||locked(other)) ? .95 : .47);
            if(!locked(id)){p.x+=dx*push;p.y+=dy*push;}
            if(!locked(other)){q.x-=dx*push;q.y-=dy*push;}
          }
        }
        const key=col*65536+row;
        if(!grid.has(key))grid.set(key,[]);
        grid.get(key).push(id);
      }
    }
    return points;
  }
  function curve(a, b, key) {
    const dx=b.x-a.x, dy=b.y-a.y, length=Math.hypot(dx,dy) || 1;
    const sign=hash(key)&1 ? 1 : -1;
    const bend=sign*Math.min(120,length*.31);
    return { x:(a.x+b.x)/2-dy/length*bend, y:(a.y+b.y)/2+dx/length*bend };
  }
  function bezier(a,c,b,t) {
    const q=1-t;return {x:q*q*a.x+2*q*t*c.x+t*t*b.x,y:q*q*a.y+2*q*t*c.y+t*t*b.y};
  }
  const pairKey=(a,b)=>a<b?a+':'+b:b+':'+a;
  function splitCircleTriangles(out,center,dimensions,radius,centerAlpha,edgeAlpha){
    const steps=dimensions.length*8;
    for(let i=0;i<steps;i++){
      const color=dimensions[Math.floor(i/8)];
      const a=i*TAU/steps,b=(i+1)*TAU/steps;
      out.push(center.x,center.y,...rgba(color,centerAlpha),0,0);
      out.push(center.x,center.y,...rgba(color,edgeAlpha),Math.cos(a)*radius,Math.sin(a)*radius);
      out.push(center.x,center.y,...rgba(color,edgeAlpha),Math.cos(b)*radius,Math.sin(b)*radius);
    }
  }
  function bridgeRing(out,center,dimensions,radius){
    const steps=dimensions.length*8;
    for(let i=0;i<steps;i++){
      const a=i*TAU/steps,b=(i+1)*TAU/steps,color=rgba(dimensions[Math.floor(i/8)],.95);
      const inner=radius+1.3,outer=radius+3.6;
      const v=(angle,r)=>[center.x,center.y,...color,Math.cos(angle)*r,Math.sin(angle)*r];
      out.push(...v(a,inner),...v(a,outer),...v(b,outer));
      out.push(...v(a,inner),...v(b,outer),...v(b,inner));
    }
  }

  // Each direct hit starts at 1. A carried memory inherits the product of
  // every edge weight on its strongest visible path, with an extra hop decay.
  // Paths are evaluated per depth so a stronger two-hop path can beat a weak
  // direct edge. The visual traversal never claims that an agent read them.
  function computeWeightedRipple(adjacency, origin, options = {}) {
    const maxDepth = options.maxDepth ?? 24;
    const minScore = options.minScore ?? .055;
    const maxNodes = options.maxNodes ?? 180;
    const hopRetention = options.hopRetention ?? .88;
    const layers = [new Map([[origin, { id: origin, depth: 0, score: 1, path: [origin], scores: [1] }]])];
    const best = new Map();
    for (let depth = 0; depth <= maxDepth; depth++) {
      const layer = layers[depth];
      if (!layer?.size) break;
      for (const candidate of layer.values()) {
        const previous = best.get(candidate.id);
        if (!previous || candidate.score > previous.score) best.set(candidate.id, candidate);
        if (depth === maxDepth) continue;
        if (!layers[depth + 1]) layers[depth + 1] = new Map();
        for (const [next, edge] of adjacency.get(candidate.id) || []) {
          if (candidate.path.includes(next)) continue;
          const weight = Math.max(0, Math.min(1, Number(edge.weight ?? .5)));
          const score = candidate.score * weight * hopRetention;
          if (!Number.isFinite(score) || score < minScore) continue;
          const prior = layers[depth + 1].get(next);
          if (prior && prior.score >= score) continue;
          layers[depth + 1].set(next, {
            id: next, depth: depth + 1, score,
            path: [...candidate.path, next], scores: [...candidate.scores, score],
          });
        }
      }
      const nextLayer = layers[depth + 1];
      if (nextLayer?.size > maxNodes * 2)
        layers[depth + 1] = new Map([...nextLayer].sort((a, b) => b[1].score - a[1].score).slice(0, maxNodes * 2));
    }
    const nodes = [...best.values()].sort((a, b) => b.score - a.score).slice(0, maxNodes);
    const visible = new Set(nodes.map(node => node.id));
    const links = new Map();
    for (const node of nodes) {
      for (let i = 1; i < node.path.length; i++) {
        const from = node.path[i - 1], to = node.path[i];
        if (!visible.has(from) || !visible.has(to)) continue;
        const key = pairKey(from, to), previous = links.get(key);
        if (!previous || previous.score < node.scores[i])
          links.set(key, { from, to, depth: i, score: node.scores[i] });
      }
    }
    return { nodes, links: [...links.values()].sort((a, b) => a.depth - b.depth || b.score - a.score),
      maxDepth: Math.max(0, ...nodes.map(node => node.depth)) };
  }

  function compile(gl, kind, source) {
    const shader = gl.createShader(kind); gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader compile failed');
    return shader;
  }
  function program(gl) {
    const vertex = `#version 300 es
      in vec2 aPosition; in vec4 aColor; in vec2 aLocal;
      uniform vec2 uResolution; uniform vec2 uOffset; uniform float uZoom; uniform float uDpr; uniform float uNodeScale;
      out vec4 vColor;
      void main() {
        vec2 screen = (aPosition * uZoom + uOffset + aLocal * uNodeScale) * uDpr;
        gl_Position = vec4(screen.x / uResolution.x * 2.0 - 1.0, 1.0 - screen.y / uResolution.y * 2.0, 0.0, 1.0);
        vColor = aColor;
      }`;
    const fragment = `#version 300 es
      precision mediump float; in vec4 vColor; out vec4 outColor;
      uniform float uOpacity;
      void main() { outColor = vec4(vColor.rgb,vColor.a*uOpacity); }`;
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vertex));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader link failed');
    return p;
  }
  function circleTriangles(out, center, color, radius, centerAlpha, edgeAlpha) {
    const count=10;
    const middle=rgba(color,centerAlpha), rim=rgba(color,edgeAlpha);
    for(let i=0;i<count;i++){
      const a=i*TAU/count,b=(i+1)*TAU/count;
      out.push(center.x,center.y,...middle,0,0);
      out.push(center.x,center.y,...rim,Math.cos(a)*radius,Math.sin(a)*radius);
      out.push(center.x,center.y,...rim,Math.cos(b)*radius,Math.sin(b)*radius);
    }
  }
  class GraphRenderer {
    constructor(host, mode = 'auto') {
      this.host = host; this.nodes = []; this.edges = []; this.positions = new Map(); this.adjacency = new Map();
      this.listeners = new Map(); this.selected = null; this.hovered = null; this.zoom = 1; this.offset = { x: 0, y: 0 };
      this.flashes = []; this.frame = 0; this.lastClick = 0; this.dirtyBase = true;
      this.focus = null; this.hoverFocus = null; this.focusStartedAt = 0;
      this.edgeData=new Float32Array();this.nodeData=new Float32Array();this.glowData=new Float32Array();this.overviewEdges=[];this.nodeById=new Map();
      this.canvas = document.createElement('canvas'); this.canvas.className = 'graph-stage-canvas';
      let gl = null, renderer = '';
      if (mode !== 'canvas') {
        try {
          gl = this.canvas.getContext('webgl2', { powerPreference: 'high-performance', failIfMajorPerformanceCaveat: mode === 'auto', antialias: false, alpha: true });
          if (gl) {
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
            if (mode === 'auto' && /swiftshader|llvmpipe|software/i.test(renderer)) gl = null;
          }
        } catch { gl = null; }
      }
      let gpuProgram = null;
      if (gl) { try { gpuProgram = program(gl); } catch (error) { if (mode === 'gpu') throw error; gl = null; } }
      if (!gl && mode === 'gpu') throw new Error('此浏览器无法建立硬件 WebGL2 上下文，请改用自动选择或 Canvas 2D。');
      if (!gl) this.canvas = document.createElement('canvas');
      this.canvas.className = 'graph-stage-canvas'; this.cells=document.createElement('canvas');this.cells.className='graph-cells';
      this.host.replaceChildren(this.cells,this.canvas);
      this.gl = gl; this.ctx = gl ? null : this.canvas.getContext('2d', { alpha: true });
      this.backend = gl ? 'WebGL2' : 'Canvas 2D'; this.renderer = gl ? renderer : 'Canvas 2D';
      if (gl) {
        this.p = gpuProgram; this.edgeBuffer = gl.createBuffer(); this.nodeBuffer = gl.createBuffer(); this.glowBuffer=gl.createBuffer(); this.locations = {
          position: gl.getAttribLocation(this.p, 'aPosition'), color: gl.getAttribLocation(this.p, 'aColor'), local: gl.getAttribLocation(this.p, 'aLocal'),
          resolution: gl.getUniformLocation(this.p, 'uResolution'), offset: gl.getUniformLocation(this.p, 'uOffset'), zoom: gl.getUniformLocation(this.p, 'uZoom'),
          dpr: gl.getUniformLocation(this.p, 'uDpr'), nodeScale: gl.getUniformLocation(this.p, 'uNodeScale'),
          opacity: gl.getUniformLocation(this.p, 'uOpacity'),
        };
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      this.effect = document.createElement('canvas'); this.effect.className = 'graph-effect-canvas'; this.host.append(this.effect);
      this.effectCtx = this.effect.getContext('2d');
      this.bind();
      this.resizeObserver = new ResizeObserver(() => {
        const {width, height} = this;
        if (width === this.host.clientWidth && height === this.host.clientHeight &&
            this.dpr === Math.min(window.devicePixelRatio || 1, 2)) return;
        this.resize();
        if (this.manualView) this.panBy((this.width - width) / 2, (this.height - height) / 2);
        else if (this.nodes.length) this.fit();
        // Resizing clears all three canvases. Paint before showing a blank frame.
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.draw(performance.now());
      });
      this.resizeObserver.observe(host);
      this.resize();
    }
    on(name, fn) { const list = this.listeners.get(name) || []; list.push(fn); this.listeners.set(name, list); }
    emit(name, value) { for (const fn of this.listeners.get(name) || []) fn(value); }
    bind() {
      const pointers = new Map();
      const point = e => ({ x:e.offsetX, y:e.offsetY });
      let moved = false;
      this.canvas.addEventListener('pointerdown', e => {
        if (e.button !== 0 || pointers.size >= 2) return;
        moved = pointers.size > 0;
        pointers.set(e.pointerId, point(e));
        this.canvas.setPointerCapture(e.pointerId);
      });
      this.canvas.addEventListener('pointermove', e => {
        const from = pointers.get(e.pointerId);
        if (!from) {
          if (pointers.size || e.pointerType === 'touch') return;
          const id = this.pick(e.offsetX, e.offsetY);
          if (id !== this.hovered) { this.hovered = id; this.hoverFocus = id ? computeWeightedRipple(this.adjacency, id, { maxDepth: 1, maxNodes: 20 }) : null; this.canvas.style.cursor = id ? 'pointer' : 'grab'; this.emit('hover', { nodeId: id }); this.requestDraw(); }
          return;
        }
        const to = point(e);
        if (!moved && Math.hypot(to.x - from.x, to.y - from.y) <= 4) return;
        moved = true;
        if (pointers.size === 2) {
          // Keep the point under the two-finger midpoint stable even while panning.
          const anchor = [...pointers.values()].find(p => p !== from);
          const distance = p => Math.max(1, Math.hypot(p.x - anchor.x, p.y - anchor.y));
          this.zoomBy(distance(to) / distance(from), (anchor.x + from.x) / 2, (anchor.y + from.y) / 2);
          this.panBy((to.x - from.x) / 2, (to.y - from.y) / 2);
        } else {
          this.panBy(to.x - from.x, to.y - from.y);
        }
        pointers.set(e.pointerId, to);
      });
      const release = e => pointers.delete(e.pointerId);
      this.canvas.addEventListener('pointercancel', release);
      this.canvas.addEventListener('lostpointercapture', release);
      this.canvas.addEventListener('pointerleave',()=>{
        this.hovered=null;this.hoverFocus=null;this.emit('hover',{nodeId:null});this.requestDraw();
      });
      this.canvas.addEventListener('pointerup', e => {
        if (!release(e) || moved) return;
        const id = this.pick(e.offsetX, e.offsetY);
        const double = id && id === this.selected && performance.now() - this.lastClick < 320;
        this.lastClick = performance.now();
        if (id) this.ripple(id);
        else { this.selected = null; this.focus = null; this.hovered = null; this.hoverFocus = null; this.dirtyBase = true; this.requestDraw(); }
        this.emit(double ? 'doubleClick' : 'click', { nodes: id ? [id] : [] });
      });
      this.canvas.addEventListener('wheel', e => {
        e.preventDefault();
        this.zoomBy(Math.exp(-e.deltaY * .0012), e.offsetX, e.offsetY);
      }, { passive: false });
      this.canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.emit('contextlost'); });
    }
    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
      this.width = w; this.height = h; this.dpr = dpr;
      for (const c of [this.cells, this.canvas, this.effect]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
      if (this.gl) this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.dirtyBase=true;
    }
    setGraph(nodes, edges, preserve = true, similar=new Map()) {
      const old = preserve ? new Map(this.positions) : new Map();
      // Indexing can complete after a memory was first painted. Reposition
      // just newly matched isolated cells instead of jumping the entire view.
      for(const id of similar.keys()){
        if(!this.similar?.has(id)&&!this.adjacency.has(id)&&id!==this.selected)old.delete(id);
      }
      this.similar=similar;
      this.nodes = nodes; this.edges = edges; this.positions = new Map(); this.adjacency = new Map();
      this.nodeById = new Map(nodes.map(n=>[n.id,n]));
      const degree = new Map(nodes.map(n=>[n.id,0]));
      for (const e of edges) {
        if (!degree.has(e.fromId) || !degree.has(e.toId)) continue;
        degree.set(e.fromId,degree.get(e.fromId)+(e.weight||.5));
        degree.set(e.toId,degree.get(e.toId)+(e.weight||.5));
        if(!this.adjacency.has(e.fromId))this.adjacency.set(e.fromId,[]);
        if(!this.adjacency.has(e.toId))this.adjacency.set(e.toId,[]);
        this.adjacency.get(e.fromId).push([e.toId,e]);
        this.adjacency.get(e.toId).push([e.fromId,e]);
      }
      this.degree=degree;
      if (this.selected && this.nodeById.has(this.selected)) this.focus = computeWeightedRipple(this.adjacency, this.selected);
      else { this.selected = null; this.focus = null; }
      this.hoverFocus = this.hovered && this.nodeById.has(this.hovered)
        ? computeWeightedRipple(this.adjacency, this.hovered, { maxDepth: 1, maxNodes: 20 }) : null;
      this.overviewEdges=edges.filter(e=>e.kind==='semantic'&&degree.has(e.fromId)&&degree.has(e.toId));
      this.positions=layout(nodes,this.overviewEdges,this.adjacency,old,similar);
      if (!preserve || old.size === 0) this.fit();
      this.rebuildBuffers(); this.requestDraw();
    }
    // Short, fading dendrites are local cell shapes only. No synthetic
    // node-to-node edges, propagation or continuously ticking animation.
    drawCells(){
      const ctx=this.cells.getContext('2d'),d=this.dpr,scale=this.nodeScale();
      ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,this.width,this.height);
      const gap=layoutSpacing(this.nodes.length)*this.zoom;
      for(const node of this.nodes){
        if(isEvent(node))continue;
        const p=this.point(node.id);
        if(p.x < -65 || p.y < -65 || p.x>this.width+65 || p.y>this.height+65)continue;
        const color=dimensionColor(node.dimension),seed=hash(node.id);
        const length=Math.min(gap*.65,scale*35);
        const radius=this.radius(node)*scale;
        const halo=ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,Math.max(radius*3,length*1.65));
        halo.addColorStop(0,color+'48');halo.addColorStop(1,color+'00');
        ctx.fillStyle=halo;const h=Math.max(radius*3,length*1.65);
        ctx.fillRect(p.x-h,p.y-h,h*2,h*2);
        if(length<radius*1.55 || length<4)continue;
        ctx.strokeStyle=color;ctx.lineCap='round';
        for(let i=0;i<4;i++){
          const angle=seed+i*TAU/4+((seed>>>(i*5))&15)*.079;
          const x=Math.cos(angle),y=Math.sin(angle),l=length*(.64+((seed>>>(i*3))&7)*.055);
          const w=radius*.65, bend=(i%2?1:-1)*.26*l;
          const tipX=p.x+x*l-y*bend,tipY=p.y+y*l+x*bend;
          ctx.fillStyle=color;ctx.globalAlpha=.57;
          ctx.beginPath();
          ctx.moveTo(p.x-y*w,p.y+x*w);
          ctx.bezierCurveTo(p.x+x*w*1.2-y*w,p.y+y*w*1.2+x*w,p.x+x*l*.55+y*bend*.55,p.y+y*l*.55-x*bend*.55,tipX,tipY);
          ctx.bezierCurveTo(p.x+x*l*.56+y*bend*.7,p.y+y*l*.56-x*bend*.7,p.x+x*w+y*w,p.y+y*w-x*w,p.x+y*w,p.y-x*w);
          ctx.fill();
          ctx.globalAlpha=.36;ctx.lineWidth=Math.min(1.25,radius*.21);
          ctx.beginPath();ctx.moveTo(p.x+x*l*.47,p.y+y*l*.47);
          ctx.quadraticCurveTo(p.x+x*l*.6+y*bend*.1,p.y+y*l*.6-x*bend*.1,p.x+x*l*.77+y*bend,p.y+y*l*.77-x*bend);
          ctx.stroke();
        }
        ctx.globalAlpha=1;
      }
    }
    radius(node){
      if(isEvent(node))return 2.1;
      const degree=this.degree.get(node.id)||0;
      return (node.layer==='L3'?6:node.layer==='L2'?4.7:2.6)+Math.min(2.9,Math.sqrt(degree)*1.7)+(node.importance||5)*.11;
    }
    highlight(ids){
      this.highlighted=ids;
      this.requestDraw();
    }
    drawHighlights(ctx,d){
      if(!this.highlighted)return;
      ctx.save();
      ctx.fillStyle='rgba(4,14,22,.56)';ctx.fillRect(0,0,this.effect.width,this.effect.height);
      const scale = this.nodeScale();
      for(const id of this.highlighted){
        const n=this.nodeById.get(id),p=this.point(id);
        if(!n||!p)continue;
        ctx.fillStyle=dimensionColor(n.dimension);
        const radius=(this.radius(n)+2)*scale;
        ctx.beginPath();ctx.arc(p.x*d,p.y*d,radius*.36*d,0,TAU);ctx.fill();
        ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=d*Math.min(1,.50+scale);
        ctx.beginPath();ctx.arc(p.x*d,p.y*d,(radius+3*scale)*d,0,TAU);ctx.stroke();
      }
      ctx.restore();
    }
    rebuildBuffers() {
      this.dirtyBase=true;
      if(!this.gl)return;
      const nodeData=[],glowData=[],edgeData=[];
      for(const e of this.overviewEdges){
        const a=this.positions.get(e.fromId),b=this.positions.get(e.toId);if(!a||!b)continue;
        const control=curve(a,b,pairKey(e.fromId,e.toId));
        const from=this.nodeById.get(e.fromId),to=this.nodeById.get(e.toId);
        const ca=rgba(from?.dimension,.87*Math.max(.36,e.weight??.5)),cb=rgba(to?.dimension,.87*Math.max(.36,e.weight??.5));
        const steps=10;
        for(let i=0;i<steps;i++){
          for(const j of [i,i+1]){
            const t=j/steps,p=bezier(a,control,b,t);
            const color=ca.map((v,k)=>v+(cb[k]-v)*t);
            edgeData.push(p.x,p.y,...color,0,0);
          }
        }
      }
      for(const n of this.nodes){
        const p=this.positions.get(n.id);
        const size=this.radius(n);
        const dims=identities(n);
        circleTriangles(glowData,p,n.dimension,size*2.4,isEvent(n)?.04:.20,0);
        if(dims.length>1){splitCircleTriangles(nodeData,p,dims,size,.98,.92);bridgeRing(nodeData,p,dims,size);}
        else circleTriangles(nodeData,p,n.dimension,size,isEvent(n)?.5:.98,isEvent(n)?.42:.84);
        if(!isEvent(n))circleTriangles(nodeData,p,'#f5ffff',size*.58,.98,0);
      }
      this.edgeData=new Float32Array(edgeData);this.nodeData=new Float32Array(nodeData);this.glowData=new Float32Array(glowData);
      if(this.gl){
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER,this.edgeBuffer);this.gl.bufferData(this.gl.ARRAY_BUFFER,this.edgeData,this.gl.STATIC_DRAW);
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER,this.glowBuffer);this.gl.bufferData(this.gl.ARRAY_BUFFER,this.glowData,this.gl.STATIC_DRAW);
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER,this.nodeBuffer);this.gl.bufferData(this.gl.ARRAY_BUFFER,this.nodeData,this.gl.STATIC_DRAW);
      }
      this.dirtyBase=true;
    }
    fit(ids) {
      this.manualView = false;
      const positions = (ids?.length ? ids : this.nodes.map(n=>n.id)).map(id=>this.positions.get(id)).filter(Boolean);
      if (!positions.length) return;
      const xs = positions.map(p=>p.x), ys = positions.map(p=>p.y);
      const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys);
      this.zoom = Math.max(.08,Math.min(2,Math.min((this.width-64)/Math.max(1,maxX-minX),(this.height-84)/Math.max(1,maxY-minY))));
      this.offset={x:this.width/2-(minX+maxX)/2*this.zoom,y:this.height/2-(minY+maxY)/2*this.zoom}; this.dirtyBase=true; this.requestDraw();
    }
    pick(x,y) {
      let best = null, d2 = 14*14;
      for (const n of this.nodes) {
        const p=this.positions.get(n.id); if(!p)continue;
        const sx=p.x*this.zoom+this.offset.x, sy=p.y*this.zoom+this.offset.y;
        const dist=(sx-x)**2+(sy-y)**2;
        if(dist<d2){best=n.id;d2=dist;}
      }
      return best;
    }
    // A typical connected cell and its multi-dimension ring span 20 pixels.
    // Fit that footprint to the actual spacing at this zoom, in both renderers.
    // Preserve a visible core even at the widest view. Hit testing stays independent.
    nodeScale() {
      const count=this.nodes.length;
      const cap=count<=3 ? 2.6 : count<100 ? 1.6 : 1.1;
      return Math.max(.19,Math.min(cap,layoutSpacing(count)*this.zoom/20));
    }
    edgeOpacity(){return .27+.73*Math.min(1,this.nodeScale());}
    point(id) { const p=this.positions.get(id); return p ? {x:p.x*this.zoom+this.offset.x,y:p.y*this.zoom+this.offset.y} : null; }
    reveal(id) { const p=this.point(id); if(!p)return; if(p.x<70||p.x>this.width-70||p.y<95||p.y>this.height-95){this.offset.x+=this.width/2-p.x;this.offset.y+=this.height/2-p.y;this.dirtyBase=true;this.requestDraw();} }
    panBy(x, y) {
      this.offset.x += x;
      this.offset.y += y;
      this.manualView = true;
      this.dirtyBase = true;
      this.requestDraw();
    }
    zoomBy(factor, x=this.width/2, y=this.height/2) {
      const next = Math.max(.08, Math.min(8, this.zoom * factor));
      this.offset.x = x - (x - this.offset.x) * next / this.zoom;
      this.offset.y = y - (y - this.offset.y) * next / this.zoom;
      this.zoom = next;
      this.manualView = true;
      this.dirtyBase = true;
      this.requestDraw();
    }
    flash(action) {
      const now=performance.now();
      const ids=[action.nodeId,action.fromId,action.toId].filter(id=>this.positions.has(id));
      for (const id of ids) this.flashes.push({id,start:now,life:1700,color:action.action?.includes('delete')?'#ff786d':action.action?.includes('association')?'#9abaff':'#ffe29b'});
      if (action.fromId && action.toId && this.positions.has(action.fromId) && this.positions.has(action.toId))
        this.flashes.push({from:action.fromId,to:action.toId,start:now,life:1400,color:'#89d9ff'});
      this.requestDraw();
    }
    trace(path) {
      if(!Array.isArray(path))return;
      const now=performance.now();
      for(let i=0;i<path.length;i++) {
        const id=path[i];if(!this.positions.has(id))continue;
        this.flashes.push({id,start:now+i*260,life:1250,color:i?'#75d7ff':'#ffe29b'});
        if(i>0&&id!==path[i-1]&&this.positions.has(path[i-1]))
          this.flashes.push({from:path[i-1],to:id,start:now+(i-1)*260,life:900,color:'#6fd9fb'});
      }
      this.requestDraw();
    }
    ripple(id) {
      if (!this.positions.has(id)) return null;
      this.selected = id;
      this.focus = computeWeightedRipple(this.adjacency, id);
      this.focusStartedAt = performance.now();
      this.dirtyBase = true;
      this.requestDraw();
      return this.focus;
    }
    requestDraw() { if (!this.frame) this.frame=requestAnimationFrame(t=>{this.frame=0;this.draw(t);}); }
    draw(t) {
      if (this.dirtyBase) { this.drawCells(); if (this.gl) this.drawGl(); else this.drawCanvas(); this.dirtyBase=false; this.emit('view'); }
      const fx=this.effectCtx, d=this.dpr; fx.clearRect(0,0,this.effect.width,this.effect.height);
      if(!this.selected)this.drawHighlights(fx,d);
      if(this.selected){fx.fillStyle='rgba(3,11,21,.58)';fx.fillRect(0,0,this.effect.width,this.effect.height);}
      const guide=this.selected&&this.guide?.id===this.selected?this.guide:null;
      const propagating = guide?false:this.drawFocusLinks(fx,d,t);
      if(guide)this.drawGuide(fx,d,guide);
      this.drawSparseLabel(fx,d);
      const active=[];
      for(const f of this.flashes){const age=t-f.start;if(age<0){active.push(f);continue;}if(age>f.life)continue;active.push(f);
        const k=age/f.life, color=f.color;
        if(f.id){const p=this.point(f.id);if(!p)continue;const r=8+k*42;
          fx.strokeStyle=color;fx.globalAlpha=(1-k)*.85;fx.lineWidth=(2.5-k*1.5)*d;fx.beginPath();fx.arc(p.x*d,p.y*d,r*d,0,TAU);fx.stroke();
          fx.fillStyle=color;fx.globalAlpha=(1-k)*.55;fx.beginPath();fx.arc(p.x*d,p.y*d,Math.max(3,12*(1-k))*d,0,TAU);fx.fill();
        } else {const a=this.point(f.from),b=this.point(f.to);if(!a||!b)continue;
          const c=curve(a,b,pairKey(f.from,f.to)),p=bezier(a,c,b,k);
          fx.strokeStyle=color;fx.globalAlpha=(1-k)*.7;fx.lineWidth=2*d;fx.beginPath();fx.moveTo(a.x*d,a.y*d);
          for(let step=1;step<=12;step++){const q=bezier(a,c,b,k*step/12);fx.lineTo(q.x*d,q.y*d);}fx.stroke();
          fx.fillStyle='#ffffff';fx.globalAlpha=1-k;fx.beginPath();fx.arc(p.x*d,p.y*d,3*d,0,TAU);fx.fill();}
      }
      fx.globalAlpha=1;this.flashes=active;
      if(this.selected){const p=this.point(this.selected);if(p){fx.strokeStyle='#ffdc93';fx.lineWidth=2*d;fx.beginPath();fx.arc(p.x*d,p.y*d,17*d,0,TAU);fx.stroke();}}
      if(active.length || propagating) this.requestDraw();
    }
    drawGl() {
      const gl=this.gl,l=this.locations;gl.viewport(0,0,this.canvas.width,this.canvas.height);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.p);gl.uniform2f(l.resolution,this.canvas.width,this.canvas.height);gl.uniform2f(l.offset,this.offset.x,this.offset.y);
      gl.uniform1f(l.zoom,this.zoom);gl.uniform1f(l.dpr,this.dpr);gl.uniform1f(l.nodeScale,this.nodeScale());
      const draw=(data,buffer,mode)=>{if(!data.length)return;gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        gl.enableVertexAttribArray(l.position);gl.vertexAttribPointer(l.position,2,gl.FLOAT,false,32,0);
        gl.enableVertexAttribArray(l.color);gl.vertexAttribPointer(l.color,4,gl.FLOAT,false,32,8);
        gl.enableVertexAttribArray(l.local);gl.vertexAttribPointer(l.local,2,gl.FLOAT,false,32,24);
        gl.drawArrays(mode,0,data.length/8);};
      gl.uniform1f(l.opacity, this.edgeOpacity());
      draw(this.edgeData,this.edgeBuffer,gl.LINES);
      gl.uniform1f(l.opacity, 1);
      draw(this.glowData,this.glowBuffer,gl.TRIANGLES);
      draw(this.nodeData,this.nodeBuffer,gl.TRIANGLES);
    }
    drawFocusLinks(ctx, d, now) {
      const focus = this.selected ? this.focus : this.hoverFocus;
      if (!focus) return false;
      const elapsed = this.selected ? Math.max(0, now - this.focusStartedAt) : Infinity;
      const waveGap = Math.min(210, 2400 / Math.max(1, focus.maxDepth));
      const revealTime = Math.min(270, waveGap * 1.3);
      for (const link of focus.links) {
        const progress = Math.min(1, Math.max(0, (elapsed - link.depth * waveGap) / revealTime));
        if (!progress) continue;
        const a = this.point(link.from), b = this.point(link.to);
        if (!a || !b) continue;
        const control = curve(a, b, pairKey(link.from, link.to));
        const fromColor = COLORS[this.nodeById.get(link.from)?.dimension] || '#a6d6ff';
        const toColor = COLORS[this.nodeById.get(link.to)?.dimension] || '#a6d6ff';
        const gradient = ctx.createLinearGradient(a.x*d, a.y*d, b.x*d, b.y*d);
        gradient.addColorStop(0, fromColor); gradient.addColorStop(1, toColor);
        ctx.strokeStyle = gradient;
        ctx.globalAlpha = (.08 + .82 * link.score) * (.12 + .88 * progress);
        ctx.lineWidth = (.8 + 1.8 * link.score) * d;
        ctx.shadowColor = fromColor; ctx.shadowBlur = 8 * link.score * d;
        ctx.beginPath(); ctx.moveTo(a.x*d, a.y*d);
        ctx.quadraticCurveTo(control.x*d, control.y*d, b.x*d, b.y*d); ctx.stroke();
        ctx.shadowBlur = 0;
        if (progress < 1 && this.selected) {
          const tip = bezier(a, control, b, progress);
          ctx.fillStyle = '#effaff'; ctx.globalAlpha = link.score * (1 - progress*.45);
          ctx.beginPath(); ctx.arc(tip.x*d, tip.y*d, (2 + link.score*2)*d, 0, TAU); ctx.fill();
        }
      }
      for (const node of focus.nodes) {
        const progress = node.depth === 0 ? 1 : Math.min(1, Math.max(0, (elapsed - node.depth * waveGap) / revealTime));
        if (!progress) continue;
        const point = this.point(node.id); if (!point) continue;
        const color = COLORS[this.nodeById.get(node.id)?.dimension] || '#a6d6ff';
        const alpha = (.10 + .90 * node.score) * (.2 + .8 * progress);
        const radius = (2.2 + 4.8 * node.score) * d;
        ctx.fillStyle = color; ctx.globalAlpha = alpha * .22;
        ctx.beginPath(); ctx.arc(point.x*d, point.y*d, radius*2.4, 0, TAU); ctx.fill();
        ctx.globalAlpha = alpha; ctx.beginPath(); ctx.arc(point.x*d, point.y*d, radius, 0, TAU); ctx.fill();
      }
      ctx.globalAlpha = 1;
      return !!this.selected && elapsed < focus.maxDepth * waveGap + revealTime;
    }
    drawGuide(ctx,d,{mode,pairs,id}){
      const tint={trace:'#ffca7a',time:'#c6a8ff',similar:'#5ae6d1'}[mode];
      ctx.save();ctx.scale(d,d);ctx.strokeStyle=tint;ctx.fillStyle=tint;ctx.lineWidth=1.8;
      ctx.setLineDash(mode==='trace'?[]:mode==='time'?[2,5]:[7,5]);
      const visible=new Set([id]);
      for(const [from,to] of pairs){
        const a=this.point(from),b=this.point(to);if(!a||!b)continue;
        visible.add(from);visible.add(to);
        const c=curve(a,b,pairKey(from,to));
        ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo(c.x,c.y,b.x,b.y);ctx.stroke();
      }
      ctx.setLineDash([]);
      for(const target of visible){
        const p=this.point(target);if(!p)continue;
        ctx.beginPath();ctx.arc(p.x,p.y,target===id?7:4,0,TAU);ctx.fill();
        ctx.globalAlpha=.4;ctx.beginPath();ctx.arc(p.x,p.y,target===id?11:8,0,TAU);ctx.stroke();ctx.globalAlpha=1;
      }
      ctx.restore();
    }
    drawSparseLabel(ctx,d) {
      if(this.nodes.length!==1)return;
      const node=this.nodes[0],point=this.point(node.id);if(!point)return;
      const firstLine=(node.content||'记忆').trim().split('\n',1)[0].replace(/^#{1,6}\s+/, '');
      const label=firstLine.length>26?firstLine.slice(0,26)+'…':firstLine;
      ctx.font=`${12*d}px system-ui, sans-serif`;
      const width=Math.min(350,this.width-28,ctx.measureText(label).width/d+24);
      const rightFits=point.x+22+width<=this.width-12;
      const x=rightFits?point.x+22:Math.max(12,(this.width-width)/2);
      const y=Math.min(this.height-43,Math.max(12,rightFits?point.y-16:point.y+22));
      ctx.fillStyle='rgba(8,28,46,.92)';ctx.strokeStyle=COLORS[node.dimension]||'#b7d7ef';
      ctx.globalAlpha=.95;ctx.lineWidth=d;
      ctx.fillRect(x*d,y*d,width*d,32*d);ctx.strokeRect(x*d,y*d,width*d,32*d);
      ctx.fillStyle='#eff8ff';ctx.fillText(label,(x+12)*d,(y+21)*d,Math.max(1,width-24)*d);
      ctx.globalAlpha=1;
    }
    drawCanvas() {
      const ctx=this.ctx,d=this.dpr;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,this.width,this.height);
      const scale=this.nodeScale(), edgeAlpha=this.edgeOpacity();
      for(const e of this.overviewEdges){
        const a=this.point(e.fromId),b=this.point(e.toId);if(!a||!b)continue;
        if((a.x<0&&b.x<0)||(a.y<0&&b.y<0)||(a.x>this.width&&b.x>this.width)||(a.y>this.height&&b.y>this.height))continue;
        const c=curve(a,b,pairKey(e.fromId,e.toId));
        const gradient=ctx.createLinearGradient(a.x,a.y,b.x,b.y);
        gradient.addColorStop(0,dimensionColor(this.nodeById.get(e.fromId).dimension));
        gradient.addColorStop(1,dimensionColor(this.nodeById.get(e.toId).dimension));
        ctx.strokeStyle=gradient;
        ctx.globalAlpha=.88*edgeAlpha*Math.max(.36,e.weight??.5);ctx.lineWidth=(.75+(e.weight??.5)*.9)*(.62+.38*Math.min(1,scale));
        ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo(c.x,c.y,b.x,b.y);ctx.stroke();
      }
      for(const n of this.nodes){
        const p=this.point(n.id);if(!p||p.x<-20||p.y<-20||p.x>this.width+20||p.y>this.height+20)continue;
        const color=COLORS[n.dimension]||COLORS.event;
        const radius=this.radius(n)*scale;
        ctx.fillStyle=color;ctx.globalAlpha=isEvent(n)?.04:.10;ctx.beginPath();ctx.arc(p.x,p.y,radius*2.15,0,TAU);ctx.fill();
        ctx.globalAlpha=isEvent(n)?.55:1;
        const dims=identities(n);
        if(dims.length>1)dims.forEach((dim,i)=>{
          ctx.fillStyle=COLORS[dim];ctx.beginPath();ctx.moveTo(p.x,p.y);
          ctx.arc(p.x,p.y,radius,i*TAU/dims.length,(i+1)*TAU/dims.length);ctx.closePath();ctx.fill();
          ctx.strokeStyle=COLORS[dim];ctx.lineWidth=2*scale;ctx.beginPath();
          ctx.arc(p.x,p.y,radius+2.45*scale,i*TAU/dims.length,(i+1)*TAU/dims.length);ctx.stroke();
        });
        else {ctx.beginPath();ctx.arc(p.x,p.y,radius,0,TAU);ctx.fill();}
        if(!isEvent(n)){
          ctx.fillStyle='#edffff';ctx.globalAlpha=.9;
          ctx.beginPath();ctx.arc(p.x,p.y,radius*.4,0,TAU);ctx.fill();
        }
      }
      ctx.globalAlpha=1;
    }
    destroy(){cancelAnimationFrame(this.frame);this.resizeObserver.disconnect();this.host.replaceChildren();if(this.gl){this.gl.deleteBuffer(this.edgeBuffer);this.gl.deleteBuffer(this.nodeBuffer);this.gl.deleteBuffer(this.glowBuffer);this.gl.deleteProgram(this.p);}this.listeners.clear();}
  }
  GraphRenderer.setDimensionDefinitions=definitions=>{for(const d of definitions||[])COLORS[d.id]=d.color;};
  GraphRenderer.dimensionColor=dimensionColor;
  GraphRenderer.layout=layout;
  GraphRenderer.computeWeightedRipple = computeWeightedRipple;
  window.MindPondGraphRenderer = GraphRenderer;
})();
