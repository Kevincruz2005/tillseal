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
