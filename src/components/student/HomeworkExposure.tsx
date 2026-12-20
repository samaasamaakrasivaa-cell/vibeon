"use client";
import { useEffect, useRef } from "react";
export function HomeworkExposure({ lesson }: {lesson:string}) {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const row = marker.current?.nextElementSibling;
    if (!row || !("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      void fetch("/api/class/"+encodeURIComponent(lesson)+"/act", {method:"POST",
        headers:{"Content-Type":"application/json"}, body:JSON.stringify({type:"hwSeen"})}).catch(()=>{});
    });
    observer.observe(row);
    return () => observer.disconnect();
  },[lesson]);
  return <span hidden ref={marker} />;
}
