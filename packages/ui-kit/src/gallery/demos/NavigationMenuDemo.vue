<script setup lang="ts">
import {
  CommonNavigationMenu,
  CommonNavigationMenuContent,
  CommonNavigationMenuIndicator,
  CommonNavigationMenuItem,
  CommonNavigationMenuLink,
  CommonNavigationMenuList,
  CommonNavigationMenuTrigger,
  CommonNavigationMenuViewport,
} from '#ui-kit/common';
</script>

<template>
  <CommonNavigationMenu :viewport="false">
    <CommonNavigationMenuList>
      <CommonNavigationMenuItem>
        <CommonNavigationMenuTrigger>Docs</CommonNavigationMenuTrigger>
        <CommonNavigationMenuContent
          ><CommonNavigationMenuLink href="#"
            >Getting started</CommonNavigationMenuLink
          ></CommonNavigationMenuContent
        >
      </CommonNavigationMenuItem>
      <CommonNavigationMenuIndicator />
    </CommonNavigationMenuList>
    <CommonNavigationMenuViewport />
  </CommonNavigationMenu>
</template>
