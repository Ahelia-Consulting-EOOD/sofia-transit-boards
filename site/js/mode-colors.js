// Colours of the surface lines on the map and on the vehicle markers, by
// Gergin Borisov's answer 12 of 1 December 2026: buses dark red, excursion bus
// lines dark green, night lines black, trolleybuses light blue and trams
// orange. The values are the ones of his poster (site/css/boards.css, --p-*).
// The metro lines keep their own colours from the data.

export const MODE_COLOR = { tram: '#F7931D', trolley: '#28AAE1', bus: '#BF1E2D', excursion: '#006838', night: '#231F20' };

/** Colour key of a surface route: night, excursion, or its mode (bus, trolley, tram). */
export function surfaceKind(route) {
  if (route.night) return 'night';
  if (route.excursion) return 'excursion';
  return MODE_COLOR[route.type] ? route.type : 'bus';
}

/** Colour of a surface route. */
export const surfaceColor = (route) => MODE_COLOR[surfaceKind(route)];
