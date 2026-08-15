#!/usr/bin/env python3
"""
Setup Script for Government Funding Portal
This script helps organize files into the correct folder structure
"""

import os
import shutil

def create_folder_structure():
    """Create necessary folders"""
    folders = [
        'templates',
        'static',
        'static/css',
        'static/js'
    ]
    
    for folder in folders:
        if not os.path.exists(folder):
            os.makedirs(folder)
            print(f"✓ Created folder: {folder}")
        else:
            print(f"  Folder already exists: {folder}")

def organize_files():
    """Move files to correct locations"""
    file_mappings = {
        # Templates
        'login.html': 'templates/login.html',
        'index.html': 'templates/index.html',
        
        # CSS
        'style.css': 'static/css/style.css',
        
        # JavaScript
        'main.js': 'static/js/main.js',
        'chatbot.js': 'static/js/chatbot.js',
    }
    
    print("\n📦 Organizing files...")
    for source, destination in file_mappings.items():
        if os.path.exists(source):
            # Create destination directory if it doesn't exist
            dest_dir = os.path.dirname(destination)
            if dest_dir and not os.path.exists(dest_dir):
                os.makedirs(dest_dir)
            
            # Copy file
            shutil.copy2(source, destination)
            print(f"✓ Moved: {source} → {destination}")
        else:
            print(f"⚠ File not found: {source}")

def verify_structure():
    """Verify all files are in place"""
    print("\n🔍 Verifying structure...")
    
    required_files = {
        'Main Files': ['app.py', 'main.py', 'README.md'],
        'Templates': ['templates/login.html', 'templates/index.html'],
        'CSS': ['static/css/style.css'],
        'JavaScript': ['static/js/main.js', 'static/js/chatbot.js']
    }
    
    all_good = True
    for category, files in required_files.items():
        print(f"\n{category}:")
        for file in files:
            if os.path.exists(file):
                print(f"  ✓ {file}")
            else:
                print(f"  ✗ {file} - MISSING")
                all_good = False
    
    return all_good

def main():
    print("=" * 60)
    print("Government Funding Portal - Setup Script")
    print("=" * 60)
    
    print("\n📁 Creating folder structure...")
    create_folder_structure()
    
    organize_files()
    
    if verify_structure():
        print("\n" + "=" * 60)
        print("✅ Setup Complete!")
        print("=" * 60)
        print("\nNext steps:")
        print("1. Run: python main.py (to scrape data - takes 10-15 min)")
        print("2. Run: python app.py (to start the web server)")
        print("3. Visit: http://localhost:5000/login")
        print("4. Login with: admin/admin123")
        print("\n" + "=" * 60)
    else:
        print("\n" + "=" * 60)
        print("⚠️  Setup Incomplete - Some files are missing")
        print("=" * 60)
        print("\nPlease ensure all files are in the project directory")

if __name__ == "__main__":
    main()