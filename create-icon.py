from PIL import Image
import sys

# Open the PNG file
img = Image.open("frontend-beta/alpha hedge.png")

# Convert to RGBA if not already
if img.mode != 'RGBA':
    img = img.convert('RGBA')

# Resize to standard icon sizes
icon_sizes = [(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
img.save("optionlogy.ico", format='ICO', sizes=icon_sizes)

print("Icon created successfully: optionlogy.ico")
