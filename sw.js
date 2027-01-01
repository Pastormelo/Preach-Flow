// Cache the public shell alone. No API responses, user content or shared links.
const CACHE="pf-shell-dev";
const SHELL=["/app","/src/dna-evidence.js?v=pf-4","/src/app.js?v=pf-4","/src/styles.css?v=pf-4","/assets/preach-flow-mark.svg?v=open-word-1"];
self.addEventListener("install",event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(
    SHELL.map(path=>new Request(new URL(path,self.location.origin),{credentials:"omit",cache:"reload"}))
  )));
});
self.addEventListener("activate",event=>{
  event.waitUntil((async()=>{
    for(const name of await caches.keys()){
      if(name.startsWith("pf-shell-")&&name!==CACHE)await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=="GET"||url.origin!==self.location.origin)return;
  const key=url.pathname==="/app.html"&&!url.search?"/app":url.pathname+url.search;
  if(!SHELL.includes(key))return;
  event.respondWith((async()=>{
    try{return await fetch(event.request);}
    catch(error){
      const fallback=await (await caches.open(CACHE)).match(key);
      if(!fallback)throw error;
      return fallback;
    }
  })());
});
