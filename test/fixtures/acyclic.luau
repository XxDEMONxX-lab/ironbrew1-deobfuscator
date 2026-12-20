return (function(a, bg)
  local x
  a, bg = 0, 0
  while true do
    if a == 99 then break end
    if a == 0 then
      x = 1
      a, bg = 1, 0
      continue
    elseif a == 1 then
      if x == 1 then
        x = x + 10
        a, bg = 2, 0
        continue
      else
        a, bg = 99, 0
        continue
      end
    elseif a == 2 then
      x = x + 100
      a, bg = 99, 0
      continue
    end
  end
  return x
end)(0, 0)
