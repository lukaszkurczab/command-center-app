## Poziom 1

Dla każdej ceny wiesz dokładnie, jakiej drugiej szukasz.

## Poziom 2

Przyda się struktura, która w czasie stałym odpowiada: czy taką cenę już widziałem i gdzie.

## Poziom 3

Idź od lewej. Zanim zapiszesz bieżącą cenę, sprawdź, czy jest już zapisane jej dopełnienie.

## Poziom 4

```js
const seen = new Map(); // cena -> indeks
for (let i = 0; i < prices.length; i++) {
  // dopełnienie = ...
}
```

## Poziom 5

Trzymasz mapę cena → indeks. Dla pozycji `i` szukasz `voucher - prices[i]`; gdy jest w mapie, zwracasz oba indeksy, inaczej dopisujesz bieżącą cenę. Czas O(n), pamięć O(n).
