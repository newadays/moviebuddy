// moviebuddy.pages.dev: hands every request, as it came in, to the
// movie-buddy Worker. The request keeps its pages.dev address, so the
// Worker's own same-site check, visitor limits and share links work there
// too; nothing is copied or stored here.
export default {
  fetch(request, env) {
    return env.SITE.fetch(request);
  },
};
