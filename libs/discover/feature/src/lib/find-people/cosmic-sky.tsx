import { cn } from '@chatbot/shared-ui';
import { STAR_FIELD } from './find-people-data';

export function CosmicSky() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden bg-[#07070f]"
    >
      <div className="fu-neb absolute -top-28 -left-24 h-[420px] w-[420px] rounded-full bg-[#6366f1] opacity-[0.25] blur-[90px]" />
      <div className="fu-neb absolute top-[14%] right-[6%] h-[380px] w-[380px] rounded-full bg-[#8b5cf6] opacity-[0.27] blur-[90px]" />
      <div className="fu-neb absolute -right-24 -bottom-28 h-[360px] w-[360px] rounded-full bg-[#ec4899] opacity-[0.22] blur-[90px]" />
      <div className="fu-neb absolute bottom-[6%] left-[12%] h-[340px] w-[340px] rounded-full bg-[#38bdf8] opacity-[0.22] blur-[90px]" />

      <div className="absolute top-1/2 left-1/2 h-[540px] w-[540px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff14]" />
      <div className="absolute top-1/2 left-1/2 h-[860px] w-[860px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff0e]" />
      <div className="absolute top-1/2 left-1/2 h-[1180px] w-[1180px] -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#ffffff0a]" />

      {STAR_FIELD.map((star, index) => (
        <span
          key={index}
          className={cn(
            'fu-st absolute rounded-full bg-white',
            star.twinkle && 'fu-twinkle'
          )}
          style={{
            left: star.left,
            top: star.top,
            width: `${star.size}px`,
            height: `${star.size}px`,
            opacity: star.opacity,
            animationDelay: star.delay,
          }}
        />
      ))}
    </div>
  );
}
