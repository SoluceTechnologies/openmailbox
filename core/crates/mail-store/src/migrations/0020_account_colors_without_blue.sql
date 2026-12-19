UPDATE account SET color = -1 WHERE color % 12 = 0;

UPDATE account SET color = color % 12 - 1 WHERE color >= 0;

CREATE TEMP TABLE least_used_color AS
WITH RECURSIVE palette(color) AS (
  SELECT 0 UNION ALL SELECT color + 1 FROM palette WHERE color + 1 < 11
)
SELECT palette.color AS color FROM palette
LEFT JOIN account ON account.color = palette.color
GROUP BY palette.color
ORDER BY COUNT(account.id), palette.color
LIMIT 1;

UPDATE account SET color = (SELECT color FROM least_used_color) WHERE color = -1;

DROP TABLE least_used_color;
