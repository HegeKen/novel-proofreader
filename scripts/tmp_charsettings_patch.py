import io

path = "src/components/CharacterSettings.tsx"
with io.open(path, encoding="utf-8") as f:
    lines = f.readlines()

# 行号从 1 开始，转换为 0 基索引
def seg(start, end):
    return lines[start - 1:end]

tail = "\t\t</Dialog>\n"
new_lines = lines[:2845] + [tail] + lines[3014:]

with io.open(path, "w", encoding="utf-8") as f:
    f.writelines(new_lines)
print("done", len(lines), "->", len(new_lines))
