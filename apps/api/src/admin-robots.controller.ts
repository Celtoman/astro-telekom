import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { AdminTokenGuard } from './admin-token.guard';
import { PreviewRobotsDto, PublishRobotsDto, SaveRobotsDto } from './robots.dto';
import { RobotsSettingsService } from './robots-settings.service';

@Controller('admin/sites/:siteId/robots')
@UseGuards(AdminTokenGuard)
export class AdminRobotsController {
  constructor(private readonly robots: RobotsSettingsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  workspace(@Param('siteId') siteId: string) {
    return this.robots.workspace(siteId);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Param('siteId') siteId: string, @Body() input: PreviewRobotsDto) {
    return this.robots.preview(siteId, input);
  }

  @Put('draft')
  save(@Param('siteId') siteId: string, @Body() input: SaveRobotsDto) {
    return this.robots.save(siteId, input);
  }

  @Post('publish')
  @HttpCode(200)
  publish(@Param('siteId') siteId: string, @Body() input: PublishRobotsDto) {
    return this.robots.publish(siteId, input);
  }
}
