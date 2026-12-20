return (function(a, bg)
  local x = 0
  a, bg = 0, 0
  while true do
    if a == 99 then break end
    if a == 0 then
      x = x + 1
      if x < 5 then
        a, bg = 0, 0
        continue
      else
        a, bg = 99, 0
        continue
      end
    end
  end
  return x
end)(0, 0)
