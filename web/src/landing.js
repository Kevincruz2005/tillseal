// The landing page's motion. Without this file everything is simply shown in its finished state.
document.documentElement.classList.add("js");

// Enough of it on screen, or enough of the screen filled by it: a short window never shows 40% of a tall part.
const enough = (entry) => entry.intersectionRatio >= 0.4 || entry.intersectionRect.height >= innerHeight * 0.4;
const seen = new IntersectionObserver((entries) => entries.forEach((entry) => {
  if (!enough(entry)) return;
  entry.target.classList.add("seen");
  seen.unobserve(entry.target);
}), { threshold: [0, 0.1, 0.2, 0.3, 0.4] });
for (const part of document.querySelectorAll("[data-reveal]")) seen.observe(part);

const scene = document.querySelector(".scene"), again = document.querySelector("#again");
const replay = () => {
  scene.classList.remove("play");
  void scene.offsetWidth; // the animations restart only after a fresh layout
  scene.classList.add("play");
};
again.addEventListener("click", replay);
again.hidden = matchMedia("(prefers-reduced-motion: reduce)").matches;
// On a phone the picture starts below the fold: hold it at the printed receipt until it is looked at.
let held;
new IntersectionObserver(([entry], watch) => {
  if (entry.intersectionRatio >= 0.5) {
    held?.forEach((animation) => animation.play());
    watch.disconnect();
  } else if (!held) {
    held = scene.getAnimations({ subtree: true });
    held.forEach((animation) => (animation.pause(), (animation.currentTime = 1250)));
  }
}, { threshold: 0.5 }).observe(scene);
